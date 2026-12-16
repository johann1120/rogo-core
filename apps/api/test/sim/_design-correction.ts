import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { expect } from 'vitest';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { loadDesignCorrectionBatch } from '../../src/change-requests/core/pipeline/design-correction/load.js';
import {
  type DesignCorrectionPreparationPorts,
  prepareDesignCorrection,
} from '../../src/change-requests/core/pipeline/design-correction/prepare.js';
import { PhaseSynthesizer } from '../../src/change-requests/core/pipeline/PhaseSynthesizer.js';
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
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { snapshotOf } from '../_helpers/snapshot-of.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { handedDeliveryOf } from './_evidence.js';
import { bundleV9WorkflowCode, createV9Worker, readV9Evidence } from './_v9.js';

export const DESIGN = 'solution_architect',
  DETAIL = 'detailed_design',
  PLAN = 'release_planner';
export type Producer = typeof DESIGN | typeof DETAIL | typeof PLAN;
const PRODUCERS: readonly Producer[] = [DESIGN, DETAIL, PLAN];
const REVIEWERS = ['design_review_l2', 'detailed_review_l2', 'plan_review_l2'];
export const WORKFLOWS = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
export const bundleDesignWorkflow = () => bundleV9WorkflowCode({ workflowsPath: WORKFLOWS });

export function designInput(maxCycles = 5): CrWorkflowInput {
  const steps: WorkflowStepRow[] = PRODUCERS.flatMap((producer, index): WorkflowStepRow[] => [
    {
      id: `opening-${producer}`,
      stepIndex: index * 2,
      nextStepIndex: null,
      kind: 'activity',
      activityType: producer,
      config: {},
    },
    {
      id: `review-${producer}`,
      stepIndex: index * 2 + 1,
      nextStepIndex: null,
      kind: 'gate_cycle',
      activityType: null,
      config: {
        producerActivityType: producer,
        validatorActivityTypes: [REVIEWERS.at(index) ?? 'missing'],
        validatorRoles: { [REVIEWERS.at(index) ?? 'missing']: 'reviewer' },
        maxCycles,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    },
  ]);
  steps.push({
    id: 'implementation',
    stepIndex: 6,
    nextStepIndex: null,
    kind: 'child_workflow',
    activityType: null,
    config: { workflowKind: 'phase' },
  });
  const definition = {
    id: 'correction-proof',
    name: 'correction-proof',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
  };
  const phaseDefinition = {
    ...definition,
    kind: 'phase' as const,
    steps: [
      {
        id: 'work',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity' as const,
        activityType: 'developer',
        config: {},
      },
    ],
  };
  return {
    changeRequestId: 'correction-proof',
    correlationId: 'correction-proof',
    definition,
    phaseDefinition,
    definitionHash: hashDefinitions({ cr: definition, phase: phaseDefinition }),
    scopeContext: {
      changeRequestId: 'correction-proof',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'project',
      projectName: 'project',
      productId: 'product',
      productName: 'product',
      customerId: 'customer',
      customerName: 'customer',
      clientId: 'client',
      clientName: 'client',
    },
  };
}
export function approved(
  call: ExecuteActivityFnInput,
  extra: Record<string, unknown> = {},
): ExecuteActivityFnResult {
  return {
    activityRecordId: call.recordId ?? 'missing-preallocated-owner',
    result: {
      status: 'success',
      artifacts: [],
      outputData: {
        shape: 'system_result',
        decision: 'approved',
        summary: 'natural correction proof',
        ...(call.activityType === PLAN
          ? { phases: [{ name: 'corrected-first' }, { name: 'corrected-second' }] }
          : {}),
        ...extra,
      },
    },
  };
}
export function rejection(
  call: ExecuteActivityFnInput,
  producers: readonly Producer[],
): ExecuteActivityFnResult {
  const failedList: FailedEntry[] = producers.map((producer, index) => {
    const delivery = handedDeliveryOf(call, producer);
    if (delivery === undefined) throw new Error(`review lacks exact ${producer} delivery`);
    return {
      source: 'reviewer',
      reviewer: call.activityType,
      producer,
      obligationId: `${producer}#1`,
      ledgerDigest: delivery.ledgerDigest,
      deliveryRecordId: delivery.recordId,
      reason: `retained-finding-${String(index)}`,
      toHold: 'correct the specified behavior',
      anchor: 'overview',
      findingId: `F${String(index)}`,
    };
  });
  return approved(call, {
    decision: 'rejected',
    comments: 'retained design and planner findings',
    payload: { verdict: 'revise' },
    failedList,
  });
}
export interface CorrectionWorld {
  input: CrWorkflowInput;
  calls: ExecuteActivityFnInput[];
  states: CrProgressState[];
  cleanup: string[];
  phases: string[];
  synthesisCalls: number;
  projectionFailures: string[];
  extraRuns: { workflowId: string; runId: string }[];
  env: TestWorkflowEnvironment;
  ports: DesignCorrectionPreparationPorts;
}
export async function correctionWorld(
  bundle: WorkflowBundleWithSourceMap,
  options: {
    producers: readonly Producer[];
    reviewRounds?: readonly (readonly Producer[])[];
    name?: string;
    // The captured fixtures' file prefix (default `design-correction`).
    fixturePrefix?: string;
    // Every review gate's base allowance (default 5).
    maxCycles?: number;
    // The escapes the n-th capture of the accepted design deliveries reports (0-based), as the
    // real activity reads them off the records (verified-review-cycle 7.2).
    escapesAt?(capture: number, world: CorrectionWorld): EscapedDesignEntry[] | undefined;
    // A delivery of the scenario's own in place of the default one; undefined: the default.
    execute?(
      call: ExecuteActivityFnInput,
      world: CorrectionWorld,
    ): ExecuteActivityFnResult | undefined;
    can?: boolean;
    failPreparationAfterCleanup?: boolean;
    failSynthesisAfterFirstCreate?: boolean;
    failProjectionAtStages?: boolean;
    project?(state: CrProgressState, world: CorrectionWorld): Promise<void>;
    run?(
      world: CorrectionWorld,
      handle: Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>,
    ): Promise<void>;
  },
): Promise<CorrectionWorld> {
  const env = await TestWorkflowEnvironment.createLocal(
    options.can
      ? {
          server: {
            extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=70'],
          },
        }
      : {},
  );
  const input = designInput(options.maxCycles);
  const phaseService = storeRuns().phases;
  const createPhase = phaseService.create.bind(phaseService);
  let phaseCreates = 0;
  phaseService.create = async (requested) => {
    const row = await createPhase(requested);
    if (options.failSynthesisAfterFirstCreate && phaseCreates++ === 0)
      throw ApplicationFailure.create({
        message: 'lost first new phase acknowledgement',
        type: 'TransientTestFailure',
      });
    return row;
  };
  registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
  registerPhaseService(phaseService);
  // No run opened: the phases are made with no run (activity-data-model 3.3).
  registerRunHistory(storeRuns().history);
  const synthesizer = new PhaseSynthesizer();
  const world: CorrectionWorld = {
    input,
    calls: [],
    states: [],
    cleanup: [],
    phases: [],
    synthesisCalls: 0,
    projectionFailures: [],
    extraRuns: [],
    env,
    ports: undefined as unknown as DesignCorrectionPreparationPorts,
  };
  const current = () => world.states.at(-1);
  const frozen = {
    cr: input.definition,
    phase: input.phaseDefinition,
    hash: input.definitionHash ?? '',
  };
  world.ports = {
    crStates: {
      read: () => {
        const state = current();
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
    crDocuments: {
      capture: () => {
        world.cleanup.push('capture');
        return Promise.resolve();
      },
    },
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
        world.cleanup.push('anchors');
        return 0;
      },
    },
    runInterventions: {
      clearSteps: async (_cr, _keys, guard) => {
        await guard?.();
        world.cleanup.push('interventions');
      },
    },
    phases: {
      supersedeExact: (_cr, ids) => {
        expect(ids).toEqual([]);
        world.cleanup.push('supersede-exact');
        return Promise.resolve();
      },
    },
  };
  let planReviews = 0,
    preparationAttempts = 0,
    captures = 0;
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'correction-proof',
    workflowBundle: bundle,
    // Every workflow task restores from real server history rather than a cached local state.
    maxCachedWorkflows: 0,
    activities: {
      publishEventFn: () => Promise.resolve(),
      cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
      cleanupCrWorktreeFn: () => Promise.resolve(),
      resolvePanelsFn: () => Promise.resolve({}),
      // The convergence question's two checkpoints (verified-review-cycle 8.2): the real activity
      // reads the records; here the delivery's id stands for its text.
      convergenceCheckpointsFn: ({ recordId }: { recordId: string }) =>
        Promise.resolve({ text: `checkpoint ending at ${recordId}` }),
      projectCrStateFn: async ({ state }: { state: CrProgressState }) => {
        world.states.push(structuredClone(state));
        await options.project?.(state, world);
        const operation = state.designCorrection;
        const delivered =
          operation?.stage === 'reopened' &&
          operation.targetKeys.some((key) => {
            const step = new Map(Object.entries(state.steps)).get(key);
            return step?.status === 'success' && step.deliveryRecordRef !== undefined;
          });
        const stage = delivered ? 'delivered' : operation?.stage;
        if (
          options.failProjectionAtStages &&
          stage !== undefined &&
          !world.projectionFailures.includes(stage)
        ) {
          world.projectionFailures.push(stage);
          throw ApplicationFailure.create({
            message: `lost ${stage} checkpoint acknowledgement`,
            type: 'TransientTestFailure',
          });
        }
      },
      captureAcceptedDesignDeliveriesFn: ({
        deliveries,
      }: {
        deliveries: Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>[];
      }) => {
        const escapes = options.escapesAt?.(captures++, world);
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
      loadDesignCorrectionBatchFn: (requested: Parameters<typeof loadDesignCorrectionBatch>[0]) =>
        loadDesignCorrectionBatch(requested, world.ports),
      prepareDesignCorrectionFn: async (
        requested: Parameters<typeof prepareDesignCorrection>[0],
      ) => {
        const result = await prepareDesignCorrection(requested, world.ports);
        if (options.failPreparationAfterCleanup && preparationAttempts++ === 0)
          throw ApplicationFailure.create({
            message: 'lost preparation completion acknowledgement',
            type: 'TransientTestFailure',
          });
        return result;
      },
      executeActivityFn: (call: ExecuteActivityFnInput) => {
        world.calls.push(structuredClone(call));
        const own = options.execute?.(call, world);
        if (own !== undefined) return Promise.resolve(own);
        if (call.activityType !== 'plan_review_l2') return Promise.resolve(approved(call));
        const failed = (options.reviewRounds ?? [options.producers]).at(planReviews++);
        return Promise.resolve(failed === undefined ? approved(call) : rejection(call, failed));
      },
      // The planner's output by its record id, as the real activity loads it.
      synthesizePhasesFn: async ({ producer }: { producer: { activityRecordId: string } }) => {
        world.synthesisCalls++;
        const planner = world.calls.findLast(
          (call) => call.recordId === producer.activityRecordId && call.activityType === PLAN,
        );
        if (planner === undefined)
          throw new Error(`no ${PLAN} record ${producer.activityRecordId}`);
        const rows = await synthesizer.synthesize(
          input.changeRequestId,
          (approved(planner).result.outputData ?? null) as Record<string, unknown> | null,
        );
        world.phases = rows.map((row) => row.id);
        return rows;
      },
      transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    },
  });
  try {
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        workflowId: input.changeRequestId,
        taskQueue: 'correction-proof',
        args: [input],
      });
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
        let runs = 0;
        const executions = [
          { workflowId: input.changeRequestId, runId: handle.firstExecutionRunId },
          ...world.extraRuns,
        ];
        for (const [executionIndex, execution] of executions.entries()) {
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
            runs++;
            const directory = process.env['ROGO_DESIGN_CORRECTION_CAPTURE_DIR'];
            if (directory !== undefined) {
              // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit test-runner artifact directory, never a production path.
              await mkdir(directory, { recursive: true });
              const name = options.name ?? options.producers.join('-');
              // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed scenario name plus numeric run under the explicit artifact directory.
              await writeFile(
                path.join(
                  directory,
                  `${options.fixturePrefix ?? 'design-correction'}-${name}-execution${String(executionIndex)}-run${String(runs)}.json`,
                ),
                encodeHistoryFixture(history, { workflowId: execution.workflowId }).text,
                'utf8',
              );
            }
            runId =
              history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes
                ?.newExecutionRunId ?? undefined;
          }
        }
        if (options.can) expect(runs).toBeGreaterThan(1);
      } finally {
        await handle.cancel().catch(() => {
          /* An already completed/terminated scenario needs no cancellation. */
        });
        await handle.result().catch(() => {
          /* Tests may intentionally terminate the old recovery generation. */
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
