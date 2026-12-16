// The doer/reviewer circumstances' world (plan-review-on-the-shared-doer-reviewer-base, 0.3): the
// real v9 CR workflow on @temporalio/testing's local server, every workflow task restored from
// server history (`maxCachedWorkflows: 0`), mock activities. It is `_design-correction.ts`'s world
// made general: a definition of the scenario's own (a design triage first, a definition frozen
// before the detailed-design split, a final-review gate over phases), the first worker shut down
// mid-attempt and a second one carrying on, and the state each call was dispatched on.
//
// `executeActivityFn` is the REAL one (`makeExecuteActivityFn`) over a scripted executor, so a held
// attempt hears of a worker shutdown as a real one does, through its abort signal. Every execution
// the scenario ran is replayed against the current code at the end.

import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { expect } from 'vitest';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { LEVELS } from '../../src/change-requests/core/levels/levels.js';
import { loadDesignCorrectionBatch } from '../../src/change-requests/core/pipeline/design-correction/load.js';
import {
  type DesignCorrectionPreparationPorts,
  prepareDesignCorrection,
} from '../../src/change-requests/core/pipeline/design-correction/prepare.js';
import { PhaseSynthesizer } from '../../src/change-requests/core/pipeline/PhaseSynthesizer.js';
import type { IActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerRunHistory,
  resetRunHistory,
} from '../../src/change-requests/core/ports/RunHistory.port.js';
import type {
  CorrectionDelivery,
  EscapedDesignEntry,
} from '../../src/change-requests/core/review-protocol/design-correction.js';
import type { DesignCorrectionEvidenceInput } from '../../src/change-requests/core/review-protocol/design-correction-evidence-read.js';
import { makeExecuteActivityFn } from '../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { snapshotOf } from '../_helpers/snapshot-of.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { approved, designInput, PLAN } from './_design-correction.js';
import { mockDesignCorrectionEvidence } from './_evidence.js';
import { untilWaiting } from './_parked.js';
import { createV9Worker, readV9Evidence } from './_v9.js';

export type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;
type Answer = ExecuteActivityFnResult | Promise<ExecuteActivityFnResult> | undefined;

export interface DoerReviewerWorld {
  input: CrWorkflowInput;
  taskQueue: string;
  // Every executor call, in order, as the activity received it.
  calls: ExecuteActivityFnInput[];
  // The last state the workflow checkpointed before scheduling the call, by the call's record id.
  dispatchedOn: Map<string, CrProgressState>;
  states: CrProgressState[];
  // Each capture of the accepted design deliveries, as the workflow asked for it.
  captures: Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>[][];
  // Each read of a design correction's evidence off a round's reviewer records (3.3), as the
  // workflow asked for it.
  evidence: Pick<DesignCorrectionEvidenceInput, 'gateStepKey' | 'cycle' | 'reviewRecordIds'>[];
  phases: string[];
  extraRuns: { workflowId: string; runId: string }[];
  env: TestWorkflowEnvironment;
  ports: DesignCorrectionPreparationPorts;
}

export interface DoerReviewerOptions {
  input?: CrWorkflowInput;
  // The scenario's answer to a call; undefined: approved (a planner's carries two phases).
  execute?(call: ExecuteActivityFnInput, world: DoerReviewerWorld, signal: AbortSignal): Answer;
  // The escapes the n-th capture of the accepted design deliveries reports (0-based) — or, on a
  // definition whose rows carry their level, the n-th read of a round's correction evidence.
  escapesAt?(capture: number, world: DoerReviewerWorld): EscapedDesignEntry[] | undefined;
  // Once it holds, the first worker is shut down (a held attempt is aborted with the worker's
  // shutdown) and a second worker carries the run on.
  restartWorkerWhen?: (world: DoerReviewerWorld) => boolean;
  // Drives the run; absent: the run completes on its own.
  run?(world: DoerReviewerWorld, handle: Handle): Promise<void>;
}

export const authors = (world: DoerReviewerWorld, activityType: string): ExecuteActivityFnInput[] =>
  world.calls.filter((call) => call.activityType === activityType);

export function recordIdOf(call: ExecuteActivityFnInput | undefined): string {
  const id = call?.recordId;
  if (id === undefined) throw new Error('call has no preallocated record');
  return id;
}

// A definition of the scenario's own, under the default input's identity.
export function inputWith(
  steps: WorkflowStepRow[],
  phaseSteps?: WorkflowStepRow[],
): CrWorkflowInput {
  const base = designInput();
  const definition = { ...base.definition, steps };
  const phaseDefinition =
    phaseSteps === undefined
      ? base.phaseDefinition
      : { ...base.phaseDefinition, steps: phaseSteps };
  return {
    ...base,
    definition,
    phaseDefinition,
    definitionHash: hashDefinitions({ cr: definition, phase: phaseDefinition }),
  };
}

// A gate row carrying its producer's level, from the declarations; any other row as it is.
function withLevel(step: WorkflowStepRow): WorkflowStepRow {
  if (step.kind !== 'gate_cycle') return step;
  const level = LEVELS.find((entry) => entry.doer === step.config.producerActivityType);
  if (level === undefined) return step;
  return {
    ...step,
    config: {
      ...step.config,
      levelId: level.id,
      levelParent: level.parent,
      ...(level.parentWhenSkipped !== undefined && {
        levelParentWhenSkipped: level.parentWhenSkipped,
      }),
    },
  };
}

// The input with every level's gate row carrying its level, as the step tables write it since
// plan-review-on-the-shared-doer-reviewer-base 3.1 (`gateRowConfigOf`): its id and parents, from the
// declarations. A phase template with no gate gains the developer's code review, as every built
// phase template has one — the row that declares the developer's level.
export function levelled(base: CrWorkflowInput = designInput()): CrWorkflowInput {
  const phaseSteps = base.phaseDefinition.steps.some((step) => step.kind === 'gate_cycle')
    ? base.phaseDefinition.steps
    : renumbered([
        ...base.phaseDefinition.steps,
        {
          id: 'code-review',
          stepIndex: 0,
          nextStepIndex: null,
          kind: 'gate_cycle',
          activityType: null,
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: ['code_review_l2'],
            validatorRoles: { code_review_l2: 'reviewer' },
            maxCycles: 5,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
            onExhausted: 'block',
          },
        },
      ]);
  const definition = {
    ...base.definition,
    steps: base.definition.steps.map((step) => withLevel(step)),
  };
  const phaseDefinition = {
    ...base.phaseDefinition,
    steps: phaseSteps.map((step) => withLevel(step)),
  };
  return {
    ...base,
    definition,
    phaseDefinition,
    definitionHash: hashDefinitions({ cr: definition, phase: phaseDefinition }),
  };
}

// The rows renumbered in order, so a definition built by adding or dropping rows stays contiguous.
export function renumbered(steps: WorkflowStepRow[]): WorkflowStepRow[] {
  return steps.map((step, stepIndex) => ({ ...step, stepIndex }));
}

export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  withinMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// A held attempt: it answers only when the worker running it shuts down, with the abort's reason.
export function heldUntilAborted(signal: AbortSignal): Promise<ExecuteActivityFnResult> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

// The declared level of a doer activity, and the ancestor levels it is built on (its `parent`
// chain; `parentWhenSkipped` where the parent did not run) — from the declarations, never names.
export function levelOfDoer(activityType: string): string | undefined {
  return LEVELS.find((level) => level.doer === activityType)?.id;
}
export function ancestorsOf(levelId: string, ran: (level: string) => boolean): string[] {
  const out: string[] = [];
  let level = LEVELS.find((entry) => entry.id === levelId);
  while (level?.parent != null) {
    const parent: string =
      ran(level.parent) || level.parentWhenSkipped === undefined
        ? level.parent
        : level.parentWhenSkipped;
    out.unshift(parent);
    level = LEVELS.find((entry) => entry.id === parent);
  }
  return out;
}
// The accepted CR-scope delivery of a level's doer in a state: its opening's delivery record.
export function acceptedDeliveryOf(state: CrProgressState, levelId: string): string | undefined {
  const doer = LEVELS.find((level) => level.id === levelId)?.doer;
  if (doer === undefined) return undefined;
  const step = Object.entries(state.steps).find(
    ([key, candidate]) =>
      key.startsWith('cr/') && candidate.activityType === doer && candidate.status === 'success',
  )?.[1];
  return step?.deliveryRecordRef?.kind === 'activity_record'
    ? step.deliveryRecordRef.id
    : undefined;
}

export async function doerReviewerWorld(
  bundle: WorkflowBundleWithSourceMap,
  options: DoerReviewerOptions = {},
): Promise<DoerReviewerWorld> {
  const env = await TestWorkflowEnvironment.createLocal();
  const input = options.input ?? designInput();
  const taskQueue = input.changeRequestId;
  const phaseService = storeRuns().phases;
  registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
  registerPhaseService(phaseService);
  registerRunHistory(storeRuns().history);
  const synthesizer = new PhaseSynthesizer();
  const world: DoerReviewerWorld = {
    input,
    taskQueue,
    calls: [],
    dispatchedOn: new Map(),
    states: [],
    captures: [],
    evidence: [],
    phases: [],
    extraRuns: [],
    env,
    ports: undefined as unknown as DesignCorrectionPreparationPorts,
  };
  const frozen = {
    cr: input.definition,
    phase: input.phaseDefinition,
    hash: input.definitionHash ?? '',
  };
  world.ports = {
    crStates: {
      read: () => {
        const state = world.states.at(-1);
        return Promise.resolve(
          state === undefined
            ? null
            : {
                state: snapshotOf(structuredClone(state)),
                generation: state.generation,
                seq: state.seq,
                updatedAt: new Date().toISOString(),
              },
        );
      },
    },
    crEvidence: { load: (_cr, id) => Promise.resolve(readV9Evidence(env.nativeConnection, id)) },
    frozenSettings: { read: () => Promise.resolve(null) },
    changeRequests: { readDefinition: () => Promise.resolve(frozen) },
    crDocuments: { capture: () => Promise.resolve() },
    producedDocuments: {
      byRecord: (crId, recordId) =>
        Promise.resolve([
          {
            id: `revision:${recordId}`,
            changeRequestId: crId,
            activityRecordId: recordId,
            path: 'design.md',
            content: recordId,
            contentHash: 'retained-hash',
            createdAt: new Date(),
            writeIntentId: null,
            sequence: 1,
          },
        ]),
    },
    sessionAnchors: {
      clearSteps: async (_cr, _keys, guard) => {
        await guard?.();
        return 0;
      },
    },
    runInterventions: {
      clearSteps: async (_cr, _keys, guard) => {
        await guard?.();
      },
    },
    phases: { supersedeExact: () => Promise.resolve() },
  };
  const executor: IActivityExecutor = {
    execute: async (call, opts) => {
      world.calls.push(structuredClone(call));
      const state = world.states.at(-1);
      if (call.recordId !== undefined && state !== undefined)
        world.dispatchedOn.set(call.recordId, structuredClone(state));
      const own = await options.execute?.(
        call,
        world,
        opts?.signal ?? new AbortController().signal,
      );
      return own ?? approved(call);
    },
  };
  const activities = {
    publishEventFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    resolvePanelsFn: () => Promise.resolve({}),
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
    convergenceCheckpointsFn: ({ recordId }: { recordId: string }) =>
      Promise.resolve({ text: `checkpoint ending at ${recordId}` }),
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      world.states.push(structuredClone(state));
      return Promise.resolve();
    },
    captureAcceptedDesignDeliveriesFn: ({
      deliveries,
    }: {
      deliveries: Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>[];
    }) => {
      world.captures.push(structuredClone(deliveries));
      const escapes = options.escapesAt?.(world.captures.length - 1, world);
      return Promise.resolve({
        ok: true,
        deliveries: deliveries.map((delivery) => ({
          ...delivery,
          payloadDigest: 'a'.repeat(64),
          ledgerDigest: 'b'.repeat(64),
        })),
        ...(escapes !== undefined && escapes.length > 0 && { escapes }),
      });
    },
    // The round's evidence off its reviewer records (3.3): the real identity read over the
    // records the executor would have written for the reviewers' calls (its step key, the
    // upstream it was handed), every delivery's digests as the capture's mock reports them.
    designCorrectionEvidenceFn: (requested: DesignCorrectionEvidenceInput) => {
      world.evidence.push({
        gateStepKey: requested.gateStepKey,
        cycle: requested.cycle,
        reviewRecordIds: [...requested.reviewRecordIds],
      });
      const escapes = options.escapesAt?.(world.evidence.length - 1, world);
      return mockDesignCorrectionEvidence(input, requested, world.calls, escapes);
    },
    loadDesignCorrectionBatchFn: (requested: Parameters<typeof loadDesignCorrectionBatch>[0]) =>
      loadDesignCorrectionBatch(requested, world.ports),
    prepareDesignCorrectionFn: (requested: Parameters<typeof prepareDesignCorrection>[0]) =>
      prepareDesignCorrection(requested, world.ports),
    executeActivityFn: makeExecuteActivityFn({ executor }),
    // The planner's output by its record id, as the real activity loads it.
    synthesizePhasesFn: async ({ producer }: { producer: { activityRecordId: string } }) => {
      const planner = world.calls.findLast(
        (call) => call.recordId === producer.activityRecordId && call.activityType === PLAN,
      );
      if (planner === undefined) throw new Error(`no ${PLAN} record ${producer.activityRecordId}`);
      const rows = await synthesizer.synthesize(
        input.changeRequestId,
        (approved(planner).result.outputData ?? null) as Record<string, unknown> | null,
      );
      world.phases = rows.map((row) => row.id);
      return rows;
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
  };
  const worker = () =>
    createV9Worker({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle: bundle,
      maxCachedWorkflows: 0,
      shutdownGraceTime: '100ms',
      activities,
    });
  try {
    const handle = await env.client.workflow.start(crWorkflow, {
      workflowId: input.changeRequestId,
      taskQueue,
      args: [input],
    });
    if (options.restartWorkerWhen !== undefined) {
      const restartWhen = options.restartWorkerWhen;
      const first = await worker();
      const running = first.run();
      await until('the first worker reaches its restart point', () => restartWhen(world));
      first.shutdown();
      await running;
    }
    await (await worker()).runUntil(async () => {
      try {
        if (options.run === undefined) {
          const result = await handle.result();
          const terminal = world.states.at(-1)?.lifecycle;
          const failure =
            terminal?.kind === 'terminal' && terminal.outcome === 'failed'
              ? terminal.evidenceRefs.map((ref) => readV9Evidence(env.nativeConnection, ref.id))
              : [];
          expect(result, JSON.stringify(failure)).toMatchObject({ finalStatus: 'completed' });
        } else await options.run(world, handle);
        // Every execution the scenario ran replays against the current code.
        for (const execution of [
          { workflowId: input.changeRequestId, runId: handle.firstExecutionRunId },
          ...world.extraRuns,
        ]) {
          let runId: string | undefined = execution.runId;
          while (runId !== undefined) {
            const history = await env.client.workflow
              .getHandle(execution.workflowId, runId)
              .fetchHistory();
            await Worker.runReplayHistory(
              { workflowBundle: bundle },
              history,
              execution.workflowId,
            );
            runId =
              history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes
                ?.newExecutionRunId ?? undefined;
          }
        }
      } finally {
        await handle.cancel().catch(() => {
          /* An already completed or terminated scenario needs no cancellation. */
        });
      }
    });
    return world;
  } finally {
    resetPhaseService();
    resetRunHistory();
    resetCrChangeNotifier();
    await env.teardown();
  }
}

// The run's state once a park on `stepKey` is projected and the run sits still in it.
export async function parkedAt(
  world: DoerReviewerWorld,
  handle: Handle,
  stepKey: string,
): Promise<CrProgressState> {
  await until(`a park on ${stepKey}`, () =>
    world.states.some((state) => state.park?.stepKey === stepKey),
  );
  await untilWaiting(handle);
  const { state } = await handle.query<{ state: CrProgressState }>('getState');
  if (state.park?.stepKey !== stepKey) throw new Error(`the run left its park on ${stepKey}`);
  return state;
}
