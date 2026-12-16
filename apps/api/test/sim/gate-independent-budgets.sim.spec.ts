import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrGateBudgetSummary, CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkerOptions, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  BudgetContinuationReceipt,
  BudgetContinuationSource,
} from '../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  GateCycleStepConfig,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { untilWaiting } from './_parked.js';
import {
  bundleV9WorkflowCode,
  createV9Worker,
  readV9Evidence,
  seedV9Progress,
  signalV9,
  v9Snapshot,
} from './_v9.js';

const WORKFLOWS = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const require = createRequire(import.meta.url);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;
let captureReplayBundle: WorkflowBundleWithSourceMap | undefined;
type Execute = (call: ExecuteActivityFnInput) => Promise<ExecuteActivityFnResult>;

function delivered(
  call: ExecuteActivityFnInput,
  decision = 'approved',
  extra: Record<string, unknown> = {},
): ExecuteActivityFnResult {
  return {
    activityRecordId: call.recordId ?? 'preallocated',
    result: {
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: 'natural budget fixture',
        decision,
        ...(decision === 'rejected'
          ? { comments: 'exact rejected delivery', payload: { verdict: 'revise' } }
          : {}),
        ...extra,
      },
      artifacts: [],
    },
  };
}
function input(config: Partial<GateCycleStepConfig> = {}): CrWorkflowInput {
  const steps: WorkflowStepRow[] = [
    {
      id: 'producer',
      stepIndex: 0,
      nextStepIndex: null,
      kind: 'activity',
      activityType: 'producer',
      config: {},
    },
    {
      id: 'gate',
      stepIndex: 1,
      nextStepIndex: null,
      kind: 'gate_cycle',
      activityType: null,
      config: {
        producerActivityType: 'producer',
        validatorActivityTypes: ['local_verification', 'judge'],
        validatorRoles: { local_verification: 'local_check', judge: 'reviewer' },
        maxCycles: 5,
        maxCheckFailures: 5,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
        onExhausted: 'block',
        ...config,
      },
    },
  ];
  const definition = {
    id: 'independent-budgets',
    name: 'independent-budgets',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
  };
  return {
    changeRequestId: 'independent-budgets',
    correlationId: 'independent-budgets',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'independent-budgets',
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
async function at(
  handle: Handle,
  states: CrProgressState[],
  predicate: (state: CrProgressState) => boolean,
) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    // A continued run answers with a stand-in until it has read its progress (`read: false`).
    const live = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
    const { state } = live;
    if (live.read !== false && predicate(state)) {
      await untilWaiting(handle);
      let settled = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
      while (settled.read === false) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        settled = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
      }
      expect(settled.state).toEqual(states.at(-1));
      return settled.state;
    }
    if (Date.now() > deadline)
      throw new Error(`budget workflow stopped moving: ${JSON.stringify(state.position)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
async function capture(handle: Pick<Handle, 'workflowId' | 'fetchHistory'>, name: string) {
  const history = await handle.fetchHistory();
  if (captureReplayBundle === undefined)
    throw new Error('natural capture replay bundle is unavailable');
  await Worker.runReplayHistory(
    { workflowBundle: captureReplayBundle },
    history,
    handle.workflowId,
  );
  const directory = fileURLToPath(new URL('../fixtures/histories/', import.meta.url));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed repository fixture directory.
  await mkdir(directory, { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed fixture directory with a bounded test-owned name.
  await writeFile(
    path.join(directory, `budget-${name}.json`),
    encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
  );
}

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function world(
  bundle: WorkflowBundleWithSourceMap,
  options: {
    config?: Partial<GateCycleStepConfig>;
    execute: Execute;
    workflowInput?: CrWorkflowInput;
    environment?: Parameters<typeof TestWorkflowEnvironment.createLocal>[0];
    project?(state: CrProgressState): Promise<void>;
    activities?: WorkerOptions['activities'];
    run(
      handle: Handle,
      states: CrProgressState[],
      calls: ExecuteActivityFnInput[],
      env: TestWorkflowEnvironment,
    ): Promise<void>;
  },
) {
  const env = await TestWorkflowEnvironment.createLocal(options.environment);
  const states: CrProgressState[] = [];
  const calls: ExecuteActivityFnInput[] = [];
  try {
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      workflowBundle: bundle,
      taskQueue: 'independent-budgets',
      activities: {
        ...options.activities,
        projectCrStateFn: async ({ state }: { state: CrProgressState }) => {
          states.push(structuredClone(state));
          await options.project?.(state);
        },
        executeActivityFn: (call: ExecuteActivityFnInput) => {
          calls.push(structuredClone(call));
          return options.execute(call);
        },
        publishEventFn: () => Promise.resolve(),
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        cleanupCrWorktreeFn: () => Promise.resolve(),
      },
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        workflowId: 'independent-budgets',
        taskQueue: 'independent-budgets',
        args: [options.workflowInput ?? input(options.config)],
      });
      try {
        await options.run(handle, states, calls, env);
      } finally {
        await handle.cancel().catch(() => {
          /* The fixture always retires its workflow after assertions. */
        });
        await handle.result().catch(() => {
          /* The fixture always retires its workflow after assertions. */
        });
      }
    });
  } finally {
    await env.teardown();
  }
}

// Each name carries `-own-allowance` since the correction took its own review allowance
// (verified-review-cycle 7.2, the `escaped-defect-correction` marker): the captures from before it
// stay in the corpus under their own names, replaying the inherited budget.
function correctionCaptureName(panel: boolean, capped: boolean, stop: string): string {
  if (panel) return `design-correction-l3-panel-${stop}-own-allowance`;
  if (capped) return 'design-correction-cap-own-allowance';
  return 'design-correction-own-allowance';
}

async function assertCancellationProgress(
  handle: Handle,
  states: CrProgressState[],
  env: TestWorkflowEnvironment,
  reviewStarted: ReturnType<typeof barrier>,
  reviewHeld: ReturnType<typeof barrier>,
): Promise<void> {
  await reviewStarted.promise;
  const current = (await handle.query<{ state: CrProgressState }>('getState')).state;
  expect(current.designCorrection?.progress?.['cr/design']?.stage).toBe('delivered');
  await handle.cancel();
  reviewHeld.release();
  expect((await handle.result()).finalStatus).toBe('cancelled');
  const terminal = states.at(-1);
  expect(terminal?.designCorrection?.progress?.['cr/design']?.stage).toBe('delivered');
  const historyRef = terminal?.designCorrectionHistoryRef;
  if (historyRef === undefined) throw new Error('terminal correction journal missing');
  expect(readV9Evidence(env.nativeConnection, historyRef.id)).toMatchObject({
    purpose: 'design_correction_progress',
    progress: {
      'cr/design': { stage: 'delivered', deliveryRef: { kind: 'activity_record' } },
    },
  });
  await capture(handle, 'design-correction-cancel-delivered-own-allowance');
}

describe('independent canonical gate budgets (natural Temporal)', () => {
  let plain: WorkflowBundleWithSourceMap;
  let otel: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    plain = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS });
    captureReplayBundle = plain;
    otel = await bundleV9WorkflowCode({
      workflowsPath: WORKFLOWS,
      workflowInterceptorModules: [
        require.resolve('@temporalio/interceptors-opentelemetry/lib/workflow/index.js'),
      ],
    });
  }, 120_000);

  it.each([
    { capped: false, panel: false, stop: 'none' },
    { capped: true, panel: false, stop: 'none' },
    { capped: false, panel: true, stop: 'none' },
    { capped: false, panel: true, stop: 'ask' },
    { capped: false, panel: true, stop: 'interrupt' },
    { capped: false, panel: true, stop: 'cancel-review' },
  ])('reopens the exact design and its reviews before replanning, preserving budgets, %j', async ({
    capped,
    panel,
    stop,
  }) => {
    const workflowInput = input();
    workflowInput.definitionHash = 'c'.repeat(64);
    const gate = (
      id: string,
      index: number,
      producer: string,
      reviewer: string,
    ): WorkflowStepRow => ({
      id,
      stepIndex: index,
      nextStepIndex: null,
      kind: 'gate_cycle',
      activityType: null,
      config: {
        producerActivityType: producer,
        validatorActivityTypes: [reviewer],
        validatorRoles: { [reviewer]: 'reviewer' },
        maxCycles: capped ? 1 : 5,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    workflowInput.definition.steps = [
      {
        id: 'design',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'detailed_design',
        config: {},
      },
      gate('design-review', 1, 'detailed_design', 'design_review_l2'),
      {
        id: 'plan',
        stepIndex: 2,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'release_planner',
        config: {},
      },
      gate('plan-review', 3, 'release_planner', 'plan_review_l2'),
    ];
    const panelLevels: number[] = [];
    const reviewHeld = barrier();
    const reviewStarted = barrier();
    let correctionStopped = false;
    let reviews = 0;
    const environmentReady = barrier();
    let connection: object | undefined;
    const preparedStates: CrProgressState[] = [];
    let current: CrProgressState | undefined;
    await world(plain, {
      workflowInput,
      project: (state) => {
        current = structuredClone(state);
        return Promise.resolve();
      },
      activities: {
        resolvePanelsFn: ({ level }: { level: number }) => {
          panelLevels.push(level);
          return Promise.resolve(
            panel && level === 3
              ? {
                  detailed_design: {
                    kind: 'panel',
                    panel: {
                      assignmentId: 'corrected-L3-assignment',
                      consolidatorAgentId: 'corrected-L3-consolidator',
                      members: [
                        { key: 'm1', agentId: 'member-one', family: 'one' },
                        { key: 'm2', agentId: 'member-two', family: 'two' },
                      ],
                      reviseBy: 'consolidator',
                    },
                  },
                }
              : {},
          );
        },
        captureAcceptedDesignDeliveriesFn: ({
          deliveries,
        }: {
          deliveries: { stepKey: string; activityType: string; recordId: string }[];
        }) =>
          Promise.resolve({
            ok: true,
            deliveries: deliveries.map((delivery) => ({
              ...delivery,
              payloadDigest: 'a'.repeat(64),
              ledgerDigest: 'b'.repeat(64),
            })),
          }),
        loadDesignCorrectionBatchFn: async ({ ref }: { ref: { id: string } }) => {
          await environmentReady.promise;
          if (connection === undefined) throw new Error('no owned test connection');
          return { ok: true, batch: readV9Evidence(connection, ref.id)['batch'] };
        },
        prepareDesignCorrectionFn: () => {
          if (current === undefined) throw new Error('no retained checkpoint');
          preparedStates.push(structuredClone(current));
          expect(current.designCorrection?.stage).toBe('retained');
          expect(current.position.crStepKey).toBe('cr/plan-review');
          return Promise.resolve({ reused: false });
        },
      },
      execute: (call) => {
        if (
          stop === 'cancel-review' &&
          call.activityType === 'design_review_l2' &&
          call.cycle === 2
        ) {
          reviewStarted.release();
          return reviewHeld.promise.then(() => delivered(call));
        }
        if (
          panel &&
          call.designCorrection !== undefined &&
          call.panel?.role === 'consolidator' &&
          ['ask', 'interrupt'].includes(stop) &&
          !correctionStopped
        ) {
          correctionStopped = true;
          if (stop === 'ask')
            return Promise.resolve({
              activityRecordId: call.recordId ?? 'allocated',
              result: {
                status: 'waiting',
                outputData: null,
                artifacts: [],
                waiting: {
                  ticketId: 'corrected-panel-ticket',
                  slot: {
                    changeRequestId: call.changeRequestId,
                    phaseId: null,
                    activityType: call.activityType,
                    stepKey: 'corrected-panel',
                  },
                  ask: { askId: 'corrected-panel-ask' },
                },
              },
            });
          return Promise.resolve({
            activityRecordId: call.recordId ?? 'allocated',
            result: { status: 'blocked', outputData: null, artifacts: [] },
            interrupted: {
              cause: 'worker_shutdown',
              seat: {
                phaseId: null,
                activityType: call.activityType,
                cycle: 1,
                stepId: call.stepId ?? null,
                member: null,
              },
            },
          });
        }

        if (call.activityType === 'plan_review_l2' && ++reviews === 1) {
          const base = call.reviewedDeliveries?.find(
            (delivery) => delivery.activityType === 'detailed_design',
          );
          if (base === undefined) throw new Error('review lacks exact design delivery');
          return Promise.resolve(
            delivered(call, 'rejected', {
              failedList: [
                {
                  source: 'reviewer',
                  reviewer: 'plan_review_l2',
                  producer: 'detailed_design',
                  obligationId: 'design#1',
                  ledgerDigest: base.ledgerDigest,
                  deliveryRecordId: base.recordId,
                  reason: 'Missing design behavior',
                  toHold: 'Specify the behavior',
                  anchor: 'overview',
                  findingId: 'F1',
                },
              ],
            }),
          );
        }
        if (panel && call.activityType === 'detailed_design')
          return Promise.resolve(
            delivered(call, 'approved', { assuranceLevel: 3, oneWayDoor: true }),
          );
        return Promise.resolve(delivered(call));
      },
      run: async (handle, states, calls, env) => {
        try {
          connection = env.nativeConnection;
          environmentReady.release();

          if (stop === 'cancel-review') {
            await assertCancellationProgress(handle, states, env, reviewStarted, reviewHeld);
            return;
          }
          if (stop !== 'none') {
            const waiting = await at(handle, states, (state) =>
              stop === 'ask' ? state.park?.kind === 'ask_wait' : state.park?.kind === 'error',
            );
            expect(waiting.designCorrection?.progress?.['cr/design']?.stage).toBe('pending');
            expect(waiting.steps['cr/design']?.incomingCorrection).toBeDefined();
            expect(calls.filter((call) => call.activityType === 'design_review_l2')).toHaveLength(
              1,
            );
            await signalV9(
              handle,
              stop === 'ask' ? 'answerAsk' : 'resume',
              stop === 'ask' ? { askId: 'corrected-panel-ask' } : undefined,
            );
          }
          expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
          // The correction reviews on its own allowance (verified-review-cycle 7.2): at a cap of
          // one it no longer parks on the round its gates spent before it — no grant asked.
          if (capped) expect(states.some((state) => state.park?.kind === 'exhausted')).toBe(false);
          expect(calls.map((call) => call.activityType)).toEqual([
            'detailed_design',
            'design_review_l2',
            'release_planner',
            'plan_review_l2',
            ...(panel
              ? Array.from({ length: stop === 'none' ? 3 : 4 }, () => 'detailed_design')
              : ['detailed_design']),
            'design_review_l2',
            'release_planner',
            'plan_review_l2',
          ]);
          const designs = calls.filter((call) => call.activityType === 'detailed_design');
          expect(designs[1]?.designCorrection?.base.recordId).toBe(designs[0]?.recordId);
          if (panel) {
            expect(panelLevels).toEqual(stop === 'interrupt' ? [2, 3, 3] : [2, 3]);
            expect(designs.at(-1)?.panel).toMatchObject({
              role: 'consolidator',
              agentId: 'corrected-L3-consolidator',
              assignmentId: 'corrected-L3-assignment',
            });
            expect(states.at(-1)?.steps['cr/design']?.deliveryRecordRef?.id).toBe(
              designs.at(-1)?.recordId,
            );
          }
          expect(designs[1]?.failedList).toHaveLength(1);
          expect(designs[1]?.failedList?.[0]).toMatchObject({
            producer: 'detailed_design',
            findingId: 'F1',
          });
          expect(preparedStates).toHaveLength(1);
          // The correction's own allowance (verified-review-cycle 7.2, `correctionAllowanceOf`),
          // raised on top of the round each gate spent, never lowered: the design review gets one
          // review per entry plus one, at most its base (1 + min(base, 2): 2 capped; 3 < 5 keeps
          // 5); the plan review re-reviews a planner that runs again whole, so a whole base on top
          // (1 + 1 = 2 capped; 1 + 5 = 6). The pre-marker captures (`budget-design-correction*.json`
          // without `-own-allowance`) replay the inherited 5.
          expect(states.at(-1)?.gates['cr/design-review']).toMatchObject({
            cycle: 2,
            reviewRounds: 2,
            roundAllowance: capped ? 2 : 5,
          });
          expect(states.at(-1)?.gates['cr/plan-review']).toMatchObject({
            cycle: 2,
            reviewRounds: 2,
            roundAllowance: capped ? 2 : 6,
          });
          expect(states.at(-1)?.designCorrection?.stage).toBe('reopened');
          expect(states.at(-1)?.designCorrection?.progress?.['cr/design']).toMatchObject({
            stage: 'resolved',
            deliveryRef: { id: designs.at(-1)?.recordId },
            reviewRefs: [{ kind: 'activity_record' }],
          });
          await capture(handle, correctionCaptureName(panel, capped, stop));
        } finally {
          reviewHeld.release();
        }
      },
    });
  }, 120_000);

  it.each([
    false,
    true,
  ])('reserves canonical partial continuations exactly once, finish through CAN=%s', async (completeAndCan) => {
    const opened = barrier();
    const finish = barrier();
    let source: BudgetContinuationSource | undefined;
    const developerInput = input();
    developerInput.definition.steps = [
      {
        id: 'producer',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'developer',
        config: {},
      },
    ];
    if (completeAndCan)
      developerInput.definition.steps.push({
        id: 'gate',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'gate_cycle',
        activityType: null,
        config: {
          producerActivityType: 'developer',
          validatorActivityTypes: ['judge'],
          validatorRoles: { judge: 'reviewer' },
          maxCycles: 1,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      });
    await world(plain, {
      workflowInput: developerInput,
      ...(completeAndCan
        ? {
            environment: {
              server: {
                extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=50'],
              },
            },
          }
        : {}),
      activities: {
        loadContinuationSourceHeaderFn: ({ source }: { source: BudgetContinuationSource }) =>
          Promise.resolve({
            header: {
              sourceId: source.sourceId,
              owner: source.owner,
              contractId: source.contractId,
              draftRevision: source.draftRevision,
              segment: source.segment,
              originalDeadlineAt: source.originalDeadlineAt,
            },
            digest: 'a'.repeat(64),
          }),
      },
      execute: async (call) => {
        if (call.activityType === 'judge')
          return {
            activityRecordId: call.recordId ?? 'allocated',
            result: {
              status: 'waiting',
              outputData: null,
              artifacts: [],
              waiting: {
                ticketId: 'continuation-final-review',
                slot: {
                  changeRequestId: call.changeRequestId,
                  phaseId: null,
                  activityType: 'judge',
                  stepKey: 'gate',
                },
              },
            },
          };
        const owner = call.budgetContinuationOwner;
        if (owner === undefined)
          throw new Error('developer call has no canonical continuation owner');
        source = {
          owner,
          sourceId: `${owner.activityRecordId}:submission:1`,
          contractId: 'developer@1',
          draftRevision: 1,
          segment: 1,
          originalDeadlineAt: Date.now() + 60_000,
          partialRef: { kind: 'record_bundle', id: 'partial-1' },
        };
        opened.release();
        await finish.promise;
        if (completeAndCan) return delivered(call);
        return {
          activityRecordId: owner.activityRecordId,
          result: {
            status: 'blocked',
            outputData: null,
            artifacts: [],
            errorMessage: 'partial continuation limit',
            budgetContinuationStop: {
              kind: 'limit',
              sourceId: source.sourceId,
              partialRef: source.partialRef,
            },
          },
        };
      },
      run: async (handle, states, _calls, env) => {
        await opened.promise;
        if (source === undefined) throw new Error('continuation source unavailable');
        const reserve = (value: BudgetContinuationSource) =>
          handle.executeUpdate<BudgetContinuationReceipt, [BudgetContinuationSource]>(
            'reserveContinuation',
            {
              args: [value],
              updateId: value.sourceId,
            },
          );
        const first = await reserve(source);
        expect(first).toMatchObject({ accepted: true, ordinal: 1 });
        // A separate transport Update still deduplicates against canonical source evidence.
        expect(
          await handle.executeUpdate<BudgetContinuationReceipt, [BudgetContinuationSource]>(
            'reserveContinuation',
            {
              args: [source],
              updateId: 'repeat-source',
            },
          ),
        ).toMatchObject({ accepted: true, ordinal: 1 });
        const second = {
          ...source,
          sourceId: `${source.owner.activityRecordId}:submission:2`,
          draftRevision: 2,
          segment: 2,
          partialRef: { kind: 'record_bundle' as const, id: 'partial-2' },
        };
        expect(await reserve(second)).toMatchObject({ accepted: true, ordinal: 2 });
        const third = {
          ...second,
          sourceId: `${source.owner.activityRecordId}:submission:3`,
          draftRevision: 3,
          segment: 3,
        };
        expect(await reserve(third)).toMatchObject({ accepted: false, reason: 'limit' });
        finish.release();
        if (completeAndCan) {
          const state = await at(
            handle,
            states,
            (value) => value.executionEpoch > 0 && value.park?.kind === 'verdict_wait',
          );
          expect(state.counters['cr/producer']?.continuations).toBe(2);
          const ledger = state.steps['cr/producer']?.continuationRef;
          if (ledger === undefined) throw new Error('continuation ledger missing after CAN');
          expect(readV9Evidence(env.nativeConnection, ledger.id)['entries']).toHaveLength(2);
          expect(
            await handle.executeUpdate<BudgetContinuationReceipt, [BudgetContinuationSource]>(
              'reserveContinuation',
              { args: [source], updateId: 'old-source-after-CAN' },
            ),
          ).toMatchObject({ accepted: false, reason: 'stale_epoch' });
          await signalV9(handle, 'submitHumanVerdict', {
            activityType: 'judge',
            outcome: 'approved',
          });
          expect((await handle.result()).finalStatus).toBe('completed');
          let runId: string | undefined = handle.firstExecutionRunId;
          let count = 0;
          while (runId !== undefined) {
            const run: Pick<Handle, 'workflowId' | 'fetchHistory'> = env.client.workflow.getHandle(
              handle.workflowId,
              runId,
            );
            const history: Awaited<ReturnType<Handle['fetchHistory']>> = await run.fetchHistory();
            await capture(run, `continuation-can-run${String(++count)}`);
            runId =
              history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes
                ?.newExecutionRunId ?? undefined;
            if (count > 8) throw new Error('continuation CAN exceeded bounded runs');
          }
          expect(count).toBeGreaterThan(1);
          return;
        }

        const parked = await at(handle, states, (state) => state.park?.kind === 'session_cap');
        expect(parked.counters['cr/producer']?.continuations).toBe(2);
        expect(parked.steps['cr/producer']?.activeExecutions).toBeUndefined();
        expect(parked.park?.allowedInputs).toEqual(['redo']);
        const resumed = await signalV9(handle, 'resume');
        expect(resumed).toMatchObject({ accepted: false });
        await capture(handle, 'continuation-cap');
      },
    });
  }, 120_000);

  it.each([
    false,
    true,
  ])('three rejected checks retain all five actual reviews, OTel=%s', async (traced) => {
    await world(traced ? otel : plain, {
      execute: (call) =>
        Promise.resolve(
          delivered(
            call,
            (call.activityType === 'local_verification' && (call.cycle ?? 1) <= 3) ||
              call.activityType === 'judge'
              ? 'rejected'
              : 'approved',
          ),
        ),
      async run(handle, states, calls, env) {
        const state = await at(handle, states, (value) => value.park?.kind === 'exhausted');
        expect(state.gates['cr/gate']).toMatchObject({
          reviewRounds: 5,
          checkFailures: 3,
          roundAllowance: 5,
          checkAllowance: 5,
          baseRoundAllowance: 5,
          exhaustedBudget: 'review',
          exhaustedResumeAt: 'revise',
          reviewStartedCycle: 8,
          checkFailedCycle: 3,
        });
        const reviews = calls.filter((call) => call.activityType === 'judge');
        expect(reviews.map((call) => call.cycle)).toEqual([4, 5, 6, 7, 8]);
        expect(
          reviews.map(
            (call) => (call.parameters?.['gateBudget'] as CrGateBudgetSummary).reviewRounds,
          ),
        ).toEqual([1, 2, 3, 4, 5]);
        expect(reviews.at(-1)?.parameters?.['gateBudget']).toMatchObject({
          physicalCycle: 8,
          checkFailures: 3,
          reviewRounds: 5,
        });
        const reserved = states.find((value) => value.gates['cr/gate']?.reviewReservedCycle === 4);
        expect(reserved?.gates['cr/gate']).toMatchObject({
          reviewRounds: 0,
          reviewStartedCycle: 0,
        });
        // The gate's attempts, read by placement (one-cr-store 8.4): every review is among them.
        if (reserved === undefined) throw new Error('no reserved checkpoint');
        expect(v9Snapshot(env.nativeConnection, reserved).gates['cr/gate']?.recordIds).toContain(
          reviews[0]?.recordId,
        );
        await capture(handle, `three-checks-five-reviews-${traced ? 'otel' : 'plain'}`);
      },
    });
  });

  it('parks checks at their own cap and accepts only the named check grant', async () => {
    let repaired = false;
    await world(plain, {
      config: { maxCheckFailures: 2 },
      execute: (call) =>
        Promise.resolve(
          delivered(
            call,
            call.activityType === 'local_verification' && !repaired ? 'rejected' : 'approved',
          ),
        ),
      async run(handle, states, calls) {
        const parked = await at(handle, states, (state) => state.park?.kind === 'exhausted');
        expect(parked.gates['cr/gate']).toMatchObject({
          checkFailures: 2,
          reviewRounds: 0,
          exhaustedBudget: 'checks',
          exhaustedResumeAt: 'revise',
        });
        expect(await signalV9(handle, 'grant_rounds', { budget: 'review' })).toMatchObject({
          accepted: false,
        });
        expect(calls.filter((call) => call.activityType === 'judge')).toHaveLength(0);
        repaired = true;
        expect(await signalV9(handle, 'grant_rounds', { budget: 'checks' })).toMatchObject({
          accepted: true,
        });
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(states.at(-1)?.gates['cr/gate']).toMatchObject({
          checkFailures: 2,
          checkAllowance: 3,
          reviewRounds: 1,
          roundAllowance: 5,
        });
        await capture(handle, 'check-cap-grant');
      },
    });
  });

  it('retries an interrupted reviewer in its already charged round at the review cap', async () => {
    let interrupted = false;
    await world(plain, {
      config: { maxCycles: 1 },
      execute: async (call) => {
        await Promise.resolve();
        if (call.activityType !== 'judge' || interrupted) return delivered(call);
        interrupted = true;
        return {
          activityRecordId: call.recordId ?? 'preallocated',
          result: { status: 'blocked', outputData: null, artifacts: [] },
          interrupted: {
            cause: 'worker_shutdown',
            seat: {
              phaseId: null,
              activityType: call.activityType,
              cycle: 1,
              stepId: call.stepId ?? null,
              member: null,
            },
          },
        };
      },
      async run(handle, states, calls) {
        const parked = await at(
          handle,
          states,
          (state) => state.park?.kind === 'gate_blocked' || state.park?.kind === 'error',
        );
        expect(parked.gates['cr/gate']).toMatchObject({
          cycle: 1,
          reviewRounds: 1,
          reviewStartedCycle: 1,
          roundAllowance: 1,
        });
        await signalV9(handle, 'resume');
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(
          calls.filter((call) => call.activityType === 'judge').map((call) => call.cycle),
        ).toEqual([1, 1]);
        expect(states.at(-1)?.gates['cr/gate']?.reviewRounds).toBe(1);
        await capture(handle, 'interrupted-review-at-cap');
      },
    });
  });

  it('authored one-review gates can correct failed checks without losing reviewer independence', async () => {
    await world(plain, {
      config: { maxCycles: 1 },
      execute: (call) =>
        Promise.resolve(
          delivered(
            call,
            call.activityType === 'local_verification' && (call.cycle ?? 1) < 4
              ? 'rejected'
              : 'approved',
          ),
        ),
      async run(handle, states, calls) {
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(states.at(-1)?.gates['cr/gate']).toMatchObject({
          reviewRounds: 1,
          checkFailures: 3,
          roundAllowance: 1,
        });
        expect(calls.find((call) => call.activityType === 'judge')).toMatchObject({
          cycle: 4,
          independence: { producerActivityType: 'producer' },
        });
      },
    });
  });

  it('a non-local deterministic rejection parks without spending either budget or rerunning the author', async () => {
    let repair = false;
    await world(plain, {
      config: {
        validatorActivityTypes: ['remote_ci', 'judge'],
        validatorRoles: { remote_ci: 'other_check', judge: 'reviewer' },
      },
      execute: (call) =>
        Promise.resolve(
          delivered(call, call.activityType === 'remote_ci' && !repair ? 'rejected' : 'approved'),
        ),
      async run(handle, states, calls) {
        const state = await at(handle, states, (value) => value.park?.kind === 'gate_blocked');
        expect(state.gates['cr/gate']).toMatchObject({
          cycle: 1,
          reviewRounds: 0,
          checkFailures: 0,
        });
        repair = true;
        await signalV9(handle, 'resume');
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(calls.filter((call) => call.activityType === 'producer')).toHaveLength(1);
        expect(
          calls.filter((call) => call.activityType === 'remote_ci').map((call) => call.cycle),
        ).toEqual([1, 1]);
      },
    });
  });

  it('preserves an L1 review grant when the corrected author escalates the effective base', async () => {
    await world(plain, {
      config: { discountable: true, l1MaxCycles: 2 },
      execute: async (call) => {
        await Promise.resolve();
        if (call.activityType === 'producer')
          return delivered(
            call,
            'approved',
            (call.cycle ?? 1) >= 3
              ? { assuranceLevel: 3, oneWayDoor: true }
              : { assuranceLevel: 1 },
          );
        return delivered(
          call,
          call.activityType === 'judge' && (call.cycle ?? 1) < 3 ? 'rejected' : 'approved',
        );
      },
      async run(handle, states) {
        const state = await at(handle, states, (value) => value.park?.kind === 'exhausted');
        expect(state.gates['cr/gate']).toMatchObject({
          reviewRounds: 2,
          baseRoundAllowance: 2,
          roundAllowance: 2,
        });
        await signalV9(handle, 'grant_rounds', { budget: 'review', rounds: 3 });
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(states.at(-1)?.gates['cr/gate']).toMatchObject({
          reviewRounds: 3,
          baseRoundAllowance: 5,
          roundAllowance: 8,
        });
        await capture(handle, 'escalation-preserves-grant');
      },
    });
  });

  it.each([
    'cancel',
    'pause',
  ] as const)('%s at a held reservation checkpoint follows the actual scheduling boundary', async (control) => {
    const held = barrier(),
      entered = barrier(),
      reviewStarted = barrier(),
      reviewDone = barrier();
    let heldOnce = false;
    const yielding = await bundleV9WorkflowCode({
      workflowsPath: WORKFLOWS,
      workflowInterceptorModules: [fileURLToPath(new URL('_dispatch-yield.ts', import.meta.url))],
    });
    await world(yielding, {
      project: async (state) => {
        if (!heldOnce && state.gates['cr/gate']?.reviewReservedCycle === 1) {
          heldOnce = true;
          entered.release();
          await held.promise;
        }
      },
      execute: async (call) => {
        if (call.activityType === 'judge') {
          reviewStarted.release();
          if (control === 'pause') await reviewDone.promise;
        }
        return delivered(call);
      },
      async run(handle, states, calls) {
        try {
          await entered.promise;
          if (control === 'cancel') {
            // This is real SDK scope cancellation; a stale typed control is never fabricated.
            await handle.cancel();
            held.release();
          } else {
            const queued = signalV9(handle, 'pause').then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
            held.release();
            await reviewStarted.promise;
            const receipt = await queued;
            if ('error' in receipt) throw receipt.error;
            if (!receipt.result.accepted)
              expect(await signalV9(handle, 'pause')).toMatchObject({ accepted: true });
            reviewDone.release();
            await at(handle, states, (state) => state.control.paused);
            expect(calls.filter((call) => call.activityType === 'judge')).toHaveLength(1);
            expect(states.at(-1)?.gates['cr/gate']?.reviewRounds).toBe(1);
            await signalV9(handle, 'resume');
          }
          expect((await handle.result()).finalStatus).toBe(
            control === 'cancel' ? 'cancelled' : 'completed',
          );
          expect(calls.filter((call) => call.activityType === 'judge')).toHaveLength(
            control === 'cancel' ? 0 : 1,
          );
          expect(states.at(-1)?.gates['cr/gate']).toMatchObject({
            reviewRounds: control === 'cancel' ? 0 : 1,
            reviewReservedCycle: 0,
          });
          await capture(handle, `${control}-during-dispatch-checkpoint`);
        } finally {
          held.release();
          reviewDone.release();
        }
      },
    });
  });

  it('retains an actually charged human review through a real continue-as-new and cached wait', async () => {
    await world(plain, {
      environment: {
        server: {
          extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=50'],
        },
      },
      execute: async (call) => {
        await Promise.resolve();
        if (call.activityType !== 'judge')
          return delivered(
            call,
            call.activityType === 'local_verification' && (call.cycle ?? 1) < 4
              ? 'rejected'
              : 'approved',
          );
        return {
          activityRecordId: call.recordId ?? 'preallocated',
          result: {
            status: 'waiting',
            outputData: null,
            artifacts: [],
            waiting: {
              ticketId: 'budget-human-ticket',
              slot: {
                changeRequestId: call.changeRequestId,
                phaseId: null,
                activityType: call.activityType,
                stepKey: call.stepId ?? 'gate',
              },
            },
          },
        };
      },
      async run(handle, states, calls, env) {
        const state = await at(
          handle,
          states,
          (value) => value.executionEpoch > 0 && value.park?.kind === 'verdict_wait',
        );
        expect(state.gates['cr/gate']).toMatchObject({
          cycle: 4,
          reviewRounds: 1,
          reviewStartedCycle: 4,
          checkFailures: 3,
          reviewReservedCycle: 0,
        });
        expect(calls.filter((call) => call.activityType === 'judge')).toHaveLength(1);
        await signalV9(handle, 'submitHumanVerdict', {
          activityType: 'judge',
          outcome: 'approved',
        });
        expect((await handle.result()).finalStatus).toBe('completed');
        expect(states.at(-1)?.gates['cr/gate']?.reviewRounds).toBe(1);
        let runId: string | undefined = handle.firstExecutionRunId;
        let count = 0;
        while (runId !== undefined) {
          const history = await env.client.workflow
            .getHandle(handle.workflowId, runId)
            .fetchHistory();
          await Worker.runReplayHistory({ workflowBundle: plain }, history, handle.workflowId);
          const directory = fileURLToPath(new URL('../fixtures/histories/', import.meta.url));
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed fixture directory and bounded numeric CAN run index.
          await writeFile(
            path.join(directory, `budget-human-can-run${String(++count)}.json`),
            encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
          );
          runId =
            history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes
              ?.newExecutionRunId ?? undefined;
          if (count > 8) throw new Error('budget CAN proof exceeded its bounded run chain');
        }
        expect(count).toBeGreaterThan(1);
      },
    });
  });

  it('at a retained review cap, grants review the newly corrected delivery without authoring it again', async () => {
    let approve = false;
    await world(plain, {
      config: { maxCycles: 1 },
      execute: (call) =>
        Promise.resolve(
          delivered(call, call.activityType === 'judge' && !approve ? 'rejected' : 'approved'),
        ),
      async run(handle, states, calls, env) {
        const parked = await at(handle, states, (value) => value.park?.kind === 'exhausted');
        await handle.terminate('owned retained-budget seed boundary');
        const seed = structuredClone(parked);
        seed.seq++;
        seed.park = null;
        seed.inputs = [];
        const producer = seed.steps['cr/producer'];
        const gate = seed.gates['cr/gate'];
        if (producer === undefined || gate === undefined)
          throw new Error('retained budget fixture has no exact owners');
        producer.status = 'pending';
        gate.at = 'validators';
        gate.outcome = 'open';
        gate.exhaustedBudget = null;
        gate.exhaustedResumeAt = null;
        gate.decisions = {};
        seed.position.gateAt = 'validators';
        approve = true;
        seedV9Progress(env.nativeConnection, seed);
        const corrected = await env.client.workflow.start(crWorkflow, {
          workflowId: 'retained-budget-corrected',
          taskQueue: 'independent-budgets',
          args: [{ ...input({ maxCycles: 1 }), continues: true }],
        });
        try {
          const capped = await at(
            corrected,
            states,
            (value) =>
              value.park?.kind === 'exhausted' &&
              value.gates['cr/gate']?.exhaustedResumeAt === 'validators',
          );
          expect(capped.gates['cr/gate']).toMatchObject({
            cycle: 2,
            reviewRounds: 1,
            roundAllowance: 1,
          });
          const authors = calls.filter((call) => call.activityType === 'producer').length;
          expect(authors).toBe(2);
          await signalV9(corrected, 'grant_rounds', { budget: 'review' });
          expect((await corrected.result()).finalStatus).toBe('completed');
          expect(calls.filter((call) => call.activityType === 'producer')).toHaveLength(authors);
          expect(states.at(-1)?.gates['cr/gate']).toMatchObject({
            reviewRounds: 2,
            roundAllowance: 2,
          });
          await capture(corrected, 'retained-cap-corrected-delivery');
        } finally {
          await corrected.cancel().catch(() => {
            /* The fixture always retires its workflow after assertions. */
          });
          await corrected.result().catch(() => {
            /* The fixture always retires its workflow after assertions. */
          });
        }
      },
    });
  });
});
