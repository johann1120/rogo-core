// What Resume does to a blocked park, on the real v9 CR workflow under @temporalio/testing with a
// scripted `executeActivityFn`:
//
//   - a post-run failure (the agent's result kept, then the push did not land: `blocked` with
//     `post-run: <reason>`) parks the step as an `error` that Resume or a redo may release, its
//     reason saved as evidence; Resume runs the step again on a new record and the CR completes in
//     the same generation (`test/e2e/post-run-parks.e2e.spec.ts`, its park and Resume part;
//     `resume-after-post-run.sim.spec.ts` pins the records);
//   - a step that fails again on the first Resume parks AGAIN — a new park, on the same step key and
//     cycle, a later seq, the same generation — and the second Resume completes it
//     (`test/e2e/subscription-failover.e2e.spec.ts`, "with every link cooling down the step parks
//     naming each; Resume once cleared runs it", its Resume part).

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { type Handle, settledAt } from './_redo.js';
import { bundleV9WorkflowCode, createV9Worker, readV9Evidence, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'resume-repark';
const QUEUE = 'resume-repark';
const STEP = 'developer';
const POST_RUN = 'post-run: push failed: gnutls_handshake() failed';
const NO_LINK =
  'no subscription link can run: claude-max (cooling down until 12:00), codex-plus (cooling down until 12:05)';

function input(): CrWorkflowInput {
  const definition = {
    id: CR,
    name: CR,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [STEP, 'after'].map((activityType, stepIndex) => ({
      id: activityType,
      stepIndex,
      nextStepIndex: null,
      kind: 'activity' as const,
      activityType,
      config: {},
    })),
  };
  return {
    changeRequestId: CR,
    correlationId: CR,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: CR,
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

interface World {
  calls: ExecuteActivityFnInput[];
  states: CrProgressState[];
  // The step's results, in order: `blocked` with the message, or `success` past the end.
  failures: string[];
}

function execute(w: World, call: ExecuteActivityFnInput): ExecuteActivityFnResult {
  const activityRecordId = call.recordId ?? 'unallocated';
  const failure = call.activityType === STEP ? w.failures.shift() : undefined;
  return {
    activityRecordId,
    result: {
      status: failure === undefined ? 'success' : 'blocked',
      // A post-run failure keeps the agent's result.
      outputData: { shape: 'raw', summary: 'ok', rawOutput: 'ok' },
      artifacts: [],
      ...(failure !== undefined && { errorMessage: failure }),
    },
  };
}

// The distinct parks the run entered, in order.
function parksOf(states: readonly CrProgressState[]): NonNullable<CrProgressState['park']>[] {
  const seen = new Map<string, NonNullable<CrProgressState['park']>>();
  for (const state of states) if (state.park !== null) seen.set(state.park.id, state.park);
  return [...seen.values()];
}

describe('Resume on a blocked park (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function scenario(
    failures: string[],
    fn: (ctx: { env: TestWorkflowEnvironment; w: World; handle: Handle }) => Promise<void>,
  ): Promise<World> {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const w: World = { calls: [], states: [], failures };
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            w.states.push(structuredClone(state));
          },
          executeActivityFn: (call: ExecuteActivityFnInput) => {
            w.calls.push(structuredClone(call));
            return Promise.resolve(execute(w, call));
          },
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input()],
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
        });
        await fn({ env, w, handle });
      });
    } finally {
      await env.teardown();
    }
    return w;
  }

  it('a post-run failure parks as an error Resume or a redo may release; Resume runs it again and completes', async () => {
    const w = await scenario([POST_RUN], async ({ env, w, handle }) => {
      const parked = await settledAt(handle, w.states, (s) => s.park?.kind === 'error');
      expect(parked.park).toMatchObject({
        kind: 'error',
        stepKey: `cr/${STEP}`,
        cycle: 1,
        cause: { kind: 'unknown', code: 'unknown' },
        allowedInputs: ['resume', 'redo'],
        reasonRef: { kind: 'event' },
      });
      const reasonId = parked.park?.reasonRef?.id;
      if (reasonId === undefined) throw new Error('the park has no reason evidence');
      // The reason names the post-run failure, and the agent's result is kept beside it.
      expect(readV9Evidence(env.nativeConnection, reasonId)).toMatchObject({
        reason: POST_RUN,
        output: { shape: 'raw', summary: 'ok', rawOutput: 'ok' },
      });

      expect((await signalV9(handle, resumeSignal)).accepted).toBe(true);
      expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
    });

    // The step ran again on a new record, then the next step; one park, one generation.
    expect(w.calls.map((call) => call.activityType)).toEqual([STEP, STEP, 'after']);
    expect(w.calls[0]?.recordId).not.toBe(w.calls[1]?.recordId);
    expect(parksOf(w.states)).toHaveLength(1);
    expect(new Set(w.states.map((state) => state.generation))).toEqual(new Set([0]));
    expect(w.states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  }, 30_000);

  it('a step that fails again on Resume parks again on the same step and cycle; Resume again completes', async () => {
    const w = await scenario([NO_LINK, NO_LINK], async ({ w, handle }) => {
      const first = await settledAt(handle, w.states, (s) => s.park?.kind === 'error');
      expect((await signalV9(handle, resumeSignal)).accepted).toBe(true);
      // The second park: a new one, not the first come back.
      const second = await settledAt(
        handle,
        w.states,
        (s) => s.park?.kind === 'error' && s.park.id !== first.park?.id,
      );
      expect(w.calls.map((call) => call.activityType)).toEqual([STEP, STEP]);
      expect(second.park).toMatchObject({
        kind: 'error',
        stepKey: first.park?.stepKey,
        cycle: first.park?.cycle,
        allowedInputs: ['resume', 'redo'],
      });
      expect(second.park?.id).not.toBe(first.park?.id);
      expect(second.position).toMatchObject({
        crStepKey: first.position.crStepKey,
        cycle: first.position.cycle,
      });
      expect(second.seq).toBeGreaterThan(first.seq);
      expect(second.generation).toBe(first.generation);

      expect((await signalV9(handle, resumeSignal)).accepted).toBe(true);
      expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
    });

    // Three runs of the step, each on its own record, then the next step; two parks.
    expect(w.calls.map((call) => call.activityType)).toEqual([STEP, STEP, STEP, 'after']);
    expect(new Set(w.calls.slice(0, 3).map((call) => call.recordId)).size).toBe(3);
    expect(parksOf(w.states).map((park) => park.kind)).toEqual(['error', 'error']);
    expect(new Set(w.states.map((state) => state.generation))).toEqual(new Set([0]));
    expect(w.states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  }, 30_000);
});
