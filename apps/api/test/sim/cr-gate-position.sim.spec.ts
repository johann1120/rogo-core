import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, CrStateInput } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { problemOf } from '../../src/shared/core/domain/problem.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { TestBaseConflicts } from '../_helpers/store-records.js';
import { untilWaiting } from './_parked.js';
import {
  bundleV9WorkflowCode,
  createV9Worker,
  readV9Evidence,
  signalV9,
  v9Snapshot,
} from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

function activity(id: string, stepIndex: number): WorkflowStepRow {
  return { id, stepIndex, kind: 'activity', activityType: id, nextStepIndex: null, config: {} };
}
function gate(stepIndex: number, reviewers: [string, ...string[]]): WorkflowStepRow {
  return {
    id: 'gate',
    stepIndex,
    kind: 'gate_cycle',
    activityType: null,
    nextStepIndex: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: reviewers,
      validatorRoles: fixtureValidatorRoles(reviewers),
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}
function input(steps: WorkflowStepRow[]): CrWorkflowInput {
  const definition = {
    id: 'gate-position',
    name: 'gate-position',
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    kind: 'cr' as const,
    steps,
  };
  return {
    changeRequestId: 'gate-position',
    correlationId: 'corr-gate-position',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'gate-position',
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
function delivered() {
  return {
    activityRecordId: 'preallocated',
    result: { status: 'success', outputData: { decision: 'approved' }, artifacts: [] },
  };
}
function waiting(call: ExecuteActivityFnInput) {
  return {
    activityRecordId: 'preallocated',
    result: {
      status: 'waiting',
      outputData: null,
      artifacts: [],
      waiting: {
        ticketId: `ticket-${call.activityType}-${String(call.cycle ?? 1)}`,
        slot: {
          changeRequestId: call.changeRequestId,
          phaseId: null,
          activityType: call.activityType,
          stepKey: call.stepId,
        },
      },
    },
  };
}
function deferred() {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    release() {
      if (release === undefined) throw new Error('deferred promise was not initialized');
      release();
    },
  };
}
async function at(
  handle: Handle,
  states: CrProgressState[],
  predicate: (state: CrProgressState) => boolean,
): Promise<CrProgressState> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    // A continued run answers with a stand-in until it has read its progress (`read: false`).
    const live = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
    const { state } = live;
    if (live.read !== false && predicate(state) && states.at(-1)?.seq === state.seq) return state;
    if (Date.now() > deadline)
      throw new Error(
        `canonical gate position did not settle: ${JSON.stringify({ position: state.position, park: state.park, epoch: state.executionEpoch, seq: state.seq, projectedSeq: states.at(-1)?.seq, events: (await handle.fetchHistory()).events?.length })}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
async function capture(env: TestWorkflowEnvironment, handle: Handle, name: string) {
  const dir = process.env['ROGO_GATE_POSITION_CAPTURE_DIR'];
  if (dir === undefined) return;
  let runId: string | undefined = handle.firstExecutionRunId;
  let run = 0;
  while (runId !== undefined) {
    const history = await env.client.workflow.getHandle(handle.workflowId, runId).fetchHistory();
    run++;
    await Worker.runReplayHistory(
      {
        workflowsPath: WORKFLOWS_PATH,
        interceptors: {
          workflowModules: [
            fileURLToPath(
              new URL(
                '../../src/change-requests/infrastructure/temporal/workflow-generation-interceptor.ts',
                import.meta.url,
              ),
            ),
          ],
        },
      },
      history,
      handle.workflowId,
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit isolated test-runner capture directory.
    await mkdir(dir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed scenario filename under the explicit capture directory.
    await writeFile(
      path.join(dir, `${name}-run${String(run)}.json`),
      encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
    );
    runId =
      history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ??
      undefined;
  }
}

describe('canonical dispatched gate activity (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it.each([
    { kind: 'activity', errorType: 'BaseConflictError', rejectSibling: false },
    { kind: 'parallel gate', errorType: 'BaseConflictError', rejectSibling: false },
    { kind: 'parallel gate', errorType: 'BaseConflictError', rejectSibling: true },
    { kind: 'parallel gate', errorType: 'BaseUncheckedError', rejectSibling: true },
  ] as const)('keeps the exact thrown execute record ($kind, $errorType, rejecting sibling=$rejectSibling)', async ({
    kind,
    errorType,
    rejectSibling,
  }) => {
    const env = await TestWorkflowEnvironment.createLocal();
    const states: CrProgressState[] = [];
    const calls: ExecuteActivityFnInput[] = [];
    const records = new TestBaseConflicts();
    let failed = true;
    const sibling = deferred();
    try {
      const taskQueue = 'failed-record';
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: async (call: ExecuteActivityFnInput) => {
            calls.push(call);
            if (call.activityType === 'cr_reviewer' && failed) {
              if (call.recordId === undefined) throw new Error('record was not allocated');
              if (errorType === 'BaseConflictError')
                await records.open(
                  {
                    changeRequestId: call.changeRequestId,
                    source: 'check',
                    redoRequestId: null,
                    activityType: call.activityType,
                    targetBranch: 'develop',
                    targetSha: 'target',
                    oursSha: 'ours',
                    commits: [],
                    commitsTotal: 0,
                    files: ['src/index.ts'],
                  },
                  [],
                  call.recordId,
                );
              sibling.release();
              throw ApplicationFailure.nonRetryable(
                errorType === 'BaseConflictError'
                  ? 'Merge conflict with develop in src/index.ts'
                  : 'Cannot check whether develop merges: fetch unavailable',
                errorType,
              );
            }
            if (call.activityType === 'review_b') {
              await sibling.promise;
              if (rejectSibling && call.cycle === 1)
                return {
                  ...delivered(),
                  result: {
                    ...delivered().result,
                    outputData: { decision: 'rejected', comments: 'Fix the design.' },
                  },
                };
            }
            return delivered();
          },
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      await worker.runUntil(async () => {
        const row =
          kind === 'activity' ? activity('cr_reviewer', 1) : gate(1, ['cr_reviewer', 'review_b']);
        if (row.kind === 'gate_cycle' && rejectSibling) row.config.onBlock = 'fail';
        const workflowInput = input([activity('producer', 0), row]);
        const handle = await env.client.workflow.start(crWorkflow, {
          taskQueue,
          workflowId: 'cr-failed-record',
          args: [workflowInput],
        });
        const parked = await at(handle, states, (state) => state.park !== null);
        const failedCall = calls.find((call) => call.activityType === 'cr_reviewer');
        const reasonRef = parked.park?.reasonRef;
        if (failedCall?.recordId === undefined || !reasonRef)
          throw new Error('missing exact failed delivery');
        // The snapshot's park names the failed attempt, read by placement (one-cr-store 8.4).
        const snapshot = v9Snapshot(env.nativeConnection, parked);
        expect(snapshot.park?.recordIds).toEqual([failedCall.recordId]);
        expect(parked.park?.cause.code).toBe(
          errorType === 'BaseConflictError' ? 'base_conflict' : 'base_unchecked',
        );
        expect(parked.park?.allowedInputs).not.toContain('override');
        expect(calls.filter((call) => call.activityType === 'producer')).toHaveLength(1);
        expect(snapshot.steps['cr/producer']?.recordIds).not.toContain(failedCall.recordId);
        const reason = readV9Evidence(env.nativeConnection, reasonRef.id);
        const view = projectionStatus(
          {
            state: snapshot,
            generation: parked.generation,
            seq: parked.seq,
            updatedAt: new Date().toISOString(),
          },
          { cr: workflowInput.definition, phase: workflowInput.phaseDefinition },
          { reason },
        );
        const problem = problemOf({
          view,
          records: calls.flatMap((call) =>
            call.recordId === undefined
              ? []
              : [
                  {
                    id: call.recordId,
                    phaseId: null,
                    activityType: call.activityType,
                    status: call === failedCall ? 'failed' : 'success',
                    createdAt: new Date(),
                  },
                ],
          ),
          baseConflict: await records.current(parked.crId),
        });
        expect(problem).toMatchObject({
          activityRecordId: failedCall.recordId,
          conflict:
            errorType === 'BaseConflictError'
              ? { activityType: 'cr_reviewer', files: [{ path: 'src/index.ts' }] }
              : null,
          overridable: false,
          reviews: [],
        });
        failed = false;
        await signalV9(handle, 'resume');
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
        expect(calls.filter((call) => call.activityType === 'producer')).toHaveLength(
          rejectSibling ? 2 : 1,
        );
        if (kind === 'parallel gate')
          expect(calls.filter((call) => call.activityType === 'review_b')).toHaveLength(
            rejectSibling ? 2 : 1,
          );
        const ordinarySite = kind === 'activity' ? 'activity' : 'parallel-gate';
        const captureSite = rejectSibling ? 'parallel-rejection' : ordinarySite;
        await capture(
          env,
          handle,
          `base-${errorType === 'BaseConflictError' ? 'conflict' : 'unchecked'}-${captureSite}`,
        );
      });
    } finally {
      await env.teardown();
    }
  }, 60_000);

  it('projects parallel dispatch, primary human wait, sibling handoff and the producer revise', async () => {
    const env = await TestWorkflowEnvironment.createLocal();
    const states: CrProgressState[] = [];
    const calls: string[] = [];
    const a = deferred(),
      b = deferred(),
      revise = deferred();
    try {
      const taskQueue = 'gate-position';
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: async (call: ExecuteActivityFnInput) => {
            calls.push(`${call.activityType}:${String(call.cycle ?? 1)}`);
            if (call.activityType === 'producer' && call.cycle === 2) await revise.promise;
            if (call.activityType === 'review_a') {
              if (call.cycle === 1) await a.promise;
              return waiting(call);
            }
            if (call.activityType === 'review_b' && call.cycle === 1) {
              await b.promise;
              return waiting(call);
            }
            return delivered();
          },
          publishEventFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          taskQueue,
          workflowId: 'cr-gate-position',
          args: [input([activity('producer', 0), gate(1, ['review_a', 'review_b'])])],
        });
        const running = await at(
          handle,
          states,
          (state) =>
            calls.includes('review_a:1') &&
            calls.includes('review_b:1') &&
            state.position.gateAt === 'validators',
        );
        expect(['review_a', 'review_b']).toContain(running.position.activityType);
        a.release();
        const first = await at(
          handle,
          states,
          (state) => state.park?.sourceRef?.id === 'ticket-review_a-1',
        );
        expect(first.position.activityType).toBe('review_a');
        b.release();
        await untilWaiting(handle);
        const parallel = await at(
          handle,
          states,
          (state) => state.park?.sourceRefs?.some((ref) => ref.id === 'ticket-review_b-1') === true,
        );
        expect(parallel.park?.id).toBe(first.park?.id);
        expect(parallel.position.activityType).toBe('review_a');
        expect(
          (
            await signalV9(handle, 'submitHumanVerdict', {
              activityType: 'review_a',
              outcome: 'rejected',
              comments: 'Revise the producer.',
            })
          ).accepted,
        ).toBe(true);
        const second = await at(
          handle,
          states,
          (state) => state.park?.sourceRef?.id === 'ticket-review_b-1',
        );
        expect(second.position.activityType).toBe('review_b');
        expect(Object.keys(second.steps['cr/gate']?.waitingRefs ?? [])).not.toContain(
          'review_a:cycle:1:main',
        );
        const late: CrStateInput = {
          id: 'old-review-a',
          kind: 'verdict',
          source: { kind: 'ticket', id: 'ticket-review_a-1' },
          generation: second.generation,
          parkId: second.park?.id ?? null,
          position: {
            stepKey: second.position.crStepKey,
            cycle: second.position.cycle,
            seq: second.seq,
          },
          activityType: 'review_a',
          outcome: 'approved',
        };
        expect(
          await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', { args: [late] }),
        ).toMatchObject({ accepted: false, reason: 'wrong_source' });
        expect(
          (
            await signalV9(handle, 'submitHumanVerdict', {
              activityType: 'review_b',
              outcome: 'approved',
            })
          ).accepted,
        ).toBe(true);
        const revising = await at(
          handle,
          states,
          (state) => calls.includes('producer:2') && state.position.gateAt === 'revise',
        );
        expect(revising.position.activityType).toBe('producer');
        revise.release();
        const again = await at(
          handle,
          states,
          (state) => state.park?.sourceRef?.id === 'ticket-review_a-2',
        );
        expect(again.position.activityType).toBe('review_a');
        expect(again.position.cycle).toBe(2);
        expect(
          (
            await signalV9(handle, 'submitHumanVerdict', {
              activityType: 'review_a',
              outcome: 'approved',
            })
          ).accepted,
        ).toBe(true);
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
        expect(calls).toEqual([
          'producer:1',
          'review_a:1',
          'review_b:1',
          'producer:2',
          'review_a:2',
          'review_b:2',
        ]);
        await capture(env, handle, 'gate-position-parallel-human');
      });
    } finally {
      a.release();
      b.release();
      revise.release();
      await env.teardown();
    }
  }, 60_000);

  it('restores the actual cached human gate activity after a natural continue-as-new', async () => {
    const env = await TestWorkflowEnvironment.createLocal({
      server: {
        extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=200'],
      },
    });
    const states: CrProgressState[] = [];
    const calls: string[] = [];
    const verifier = deferred();
    try {
      const taskQueue = 'gate-position-can';
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: async (call: ExecuteActivityFnInput) => {
            calls.push(call.activityType);
            if (['local_verification', 'remote_ci'].includes(call.activityType))
              await verifier.promise;
            return call.activityType === 'cr_reviewer' ? waiting(call) : delivered();
          },
          publishEventFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      await worker.runUntil(async () => {
        try {
          const handle = await env.client.workflow.start(crWorkflow, {
            taskQueue,
            workflowId: 'cr-gate-position-can',
            args: [
              input([
                activity('producer', 0),
                gate(1, ['local_verification', 'remote_ci', 'cr_reviewer']),
              ]),
            ],
          });
          // Freeze both parallel checks before adding history pressure. Otherwise remote_ci
          // can complete between a control's state query and Update, correctly rejecting its
          // stale seq fence. Control admission itself stays unchanged.
          await at(
            handle,
            states,
            () => calls.includes('local_verification') && calls.includes('remote_ci'),
          );
          for (let n = 0; n < 12; n++) {
            const receipt = await env.client.connection.withDeadline(Date.now() + 3000, () =>
              signalV9(handle, 'stepIn'),
            );
            expect(receipt.accepted, JSON.stringify(receipt)).toBe(true);
          }
          verifier.release();
          const parked = await env.client.connection
            .withDeadline(Date.now() + 10_000, () =>
              at(
                handle,
                states,
                (state) => state.executionEpoch > 0 && state.park?.kind === 'verdict_wait',
              ),
            )
            .catch((error: unknown) => {
              const last = states.at(-1);
              throw new Error(
                `cached wait did not settle: ${JSON.stringify({ calls, epoch: last?.executionEpoch, seq: last?.seq, park: last?.park, position: last?.position })}`,
                { cause: error },
              );
            });
          expect(parked.position.activityType).toBe('cr_reviewer');
          expect(calls.filter((type) => type === 'cr_reviewer')).toHaveLength(1);
          expect(
            (
              await signalV9(handle, 'submitHumanVerdict', {
                activityType: 'cr_reviewer',
                outcome: 'approved',
              })
            ).accepted,
          ).toBe(true);
          expect(
            await env.client.connection
              .withDeadline(Date.now() + 5000, () => handle.result())
              .catch(async (error: unknown) => {
                await capture(env, handle, 'gate-position-debug');
                const last = states.at(-1);
                throw new Error(
                  `cached verdict did not complete: ${JSON.stringify({ calls, epoch: last?.executionEpoch, seq: last?.seq, park: last?.park, inputs: last?.inputs, position: last?.position, gate: last?.gates['cr/gate'] })}`,
                  { cause: error },
                );
              }),
          ).toMatchObject({ finalStatus: 'completed' });
          expect(calls.filter((type) => type === 'cr_reviewer')).toHaveLength(1);
          const original = await env.client.connection.withDeadline(Date.now() + 5000, () =>
            env.client.workflow
              .getHandle(handle.workflowId, handle.firstExecutionRunId)
              .fetchHistory(),
          );
          const continued = original.events?.find(
            (event) => event.workflowExecutionContinuedAsNewEventAttributes != null,
          )?.workflowExecutionContinuedAsNewEventAttributes;
          const data = continued?.input?.payloads?.[0]?.data;
          if (data == null) throw new Error('initial human wait did not continue as new');
          // Ids only (one-cr-store 8.3): the next run read the wait from the store, where the
          // continue-as-new's own checkpoint left it.
          const carried = JSON.parse(Buffer.from(data).toString('utf8')) as Record<string, unknown>;
          expect(carried).toMatchObject({ continues: true });
          expect(carried).not.toHaveProperty('seed');
          const handedOn = states.find((state) => state.executionEpoch === 1);
          expect(handedOn?.park?.kind).toBe('verdict_wait');
          expect(handedOn?.steps['cr/gate']?.waitingRefs).toHaveProperty(
            'cr_reviewer:cycle:1:main',
          );
          await capture(env, handle, 'gate-position-cached-human');
        } finally {
          verifier.release();
        }
      });
    } finally {
      verifier.release();
      await env.teardown();
    }
  }, 60_000);
});
