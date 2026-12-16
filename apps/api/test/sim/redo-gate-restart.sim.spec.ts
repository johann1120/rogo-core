// A redo restarts a design gate from cycle 1 (_plans/one-redo-always-available.md; Phase 9 of the
// human-gate work), on the real v9 CR workflow under @temporalio/testing with scripted activities.
// The api's half of a redo — the preview, the branch reset, the pending ticket cancelled — is
// covered in `test/integration/redo-requests.int.spec.ts` and `prepare-redo.int.spec.ts`; this is
// the workflow's half: what the next generation, seeded by `clearFor`'s `recover_restart` (`_redo.ts`),
// runs.
//
// The definition is the design stretch of the CR table: the design, its review gate (a check
// `design_lens` the round runs first, then the level's reviewer `design_review_l1`, a Human — a
// ticket, `waiting`), and the final review `cr_reviewer`, a Human too. Generation 0 is driven to
// the gate's SECOND cycle: the check fails round 1, the design is revised, and round 2's reviewer
// waits on its ticket. That makes "cycle 1" and "no revise turn" mean something after the redo.
//
// Moved from `test/e2e/redo-a-design.e2e.spec.ts`, `redo-race.e2e.spec.ts` and
// `redo-while-parked.e2e.spec.ts` (their workflow parts).

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { stepKey } from '../../src/change-requests/core/deliverables/layout.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { decide } from './_human.js';
import { type Handle, redoFrom, settledAt } from './_redo.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'redo-gate-restart';
const QUEUE = 'redo-gate-restart';
const DESIGN = 'solution_architect';
const CHECK = 'local_verification';
const REVIEWER = 'design_review_l1';
const FINAL = 'cr_reviewer';
const VALIDATORS = new Set([CHECK, REVIEWER]);

function input(): CrWorkflowInput {
  const steps: WorkflowStepRow[] = [
    {
      id: DESIGN,
      stepIndex: 0,
      nextStepIndex: null,
      kind: 'activity',
      activityType: DESIGN,
      config: { statusOnEntry: 'design' },
    },
    {
      id: 'design_review',
      stepIndex: 1,
      nextStepIndex: null,
      kind: 'gate_cycle',
      activityType: null,
      config: {
        statusOnEntry: 'design_review',
        producerActivityType: DESIGN,
        validatorActivityTypes: [CHECK, REVIEWER],
        validatorRoles: { [CHECK]: 'local_check', [REVIEWER]: 'reviewer' },
        maxCycles: 5,
        maxCheckFailures: 5,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
        onExhausted: 'block',
      },
    },
    {
      id: FINAL,
      stepIndex: 2,
      nextStepIndex: null,
      kind: 'activity',
      activityType: FINAL,
      config: { statusOnEntry: 'final_review' },
    },
  ];
  const definition = {
    id: CR,
    name: CR,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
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
  // The tickets the Human steps opened, in order: `<activityType>@<stepKey>#<n>`.
  tickets: string[];
  // Generation 0's first check fails; every other check passes.
  checkFailures: number;
}

// The key the executor files the call's record and ticket under: `<stepId>/cycle-<k>`.
const keyOf = (call: ExecuteActivityFnInput): string =>
  stepKey(call.stepId ?? call.activityType, call.cycle ?? 1);

function execute(w: World, call: ExecuteActivityFnInput): ExecuteActivityFnResult {
  const activityRecordId = call.recordId ?? 'unallocated';
  if (call.activityType === REVIEWER || call.activityType === FINAL) {
    const ticketId = `${call.activityType}@${keyOf(call)}#${String(w.tickets.length + 1)}`;
    w.tickets.push(ticketId);
    return {
      activityRecordId,
      result: {
        status: 'waiting',
        outputData: null,
        artifacts: [],
        waiting: {
          ticketId,
          slot: {
            changeRequestId: CR,
            phaseId: null,
            activityType: call.activityType,
            stepKey: keyOf(call),
          },
        },
      },
    };
  }
  if (call.activityType === CHECK) {
    const failing = w.checkFailures > 0;
    if (failing) w.checkFailures -= 1;
    return {
      activityRecordId,
      result: {
        status: 'success',
        outputData: {
          shape: 'system_result',
          summary: failing ? 'the design misses the rollback' : 'checks pass',
          decision: failing ? 'rejected' : 'approved',
          ...(failing && { comments: 'the design misses the rollback' }),
        },
        artifacts: [],
      },
    };
  }
  return {
    activityRecordId,
    result: {
      status: 'success',
      outputData: { shape: 'system_result', summary: call.activityType },
      artifacts: [],
    },
  };
}

const atReviewerTicket = (state: CrProgressState): boolean =>
  state.park?.kind === 'verdict_wait' && state.park.stepKey === 'cr/design_review';
const atFinalTicket = (state: CrProgressState): boolean =>
  state.park?.kind === 'verdict_wait' && state.park.stepKey === `cr/${FINAL}`;
const kinds = (calls: readonly ExecuteActivityFnInput[]): string[] =>
  calls.map((call) => `${call.activityType}@${String(call.cycle ?? 1)}`);

// Generation 0 to the reviewer's ticket on the gate's second cycle.
async function toSecondCycleTicket(w: World, first: Handle): Promise<CrProgressState> {
  const parked = await settledAt(first, w.states, atReviewerTicket);
  expect(kinds(w.calls)).toEqual([
    `${DESIGN}@1`,
    `${CHECK}@1`,
    // The revise turn: the check's rejection threaded back to the design.
    `${DESIGN}@2`,
    `${CHECK}@2`,
    `${REVIEWER}@2`,
  ]);
  expect(w.calls[2]?.priorComments).toHaveLength(1);
  expect(w.calls[2]?.priorComments?.[0]).toContain('the design misses the rollback');
  expect(parked.position.cycle).toBe(2);
  expect(parked.park?.sourceRef).toEqual({ kind: 'ticket', id: w.tickets[0] });
  return parked;
}

describe('a redo restarts the design gate at cycle 1 (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function scenario(
    fn: (ctx: { env: TestWorkflowEnvironment; w: World; first: Handle }) => Promise<void>,
  ): Promise<World> {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const w: World = { calls: [], states: [], tickets: [], checkFailures: 1 };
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
        const first = await env.client.workflow.start(crWorkflow, {
          args: [input()],
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
        });
        await fn({ env, w, first });
      });
    } finally {
      await env.teardown();
    }
    return w;
  }

  it('redo to the design while parked on the reviewer: one design run, no revise turn, a new ticket at cycle 1', async () => {
    await scenario(async ({ env, w, first }) => {
      const before = await toSecondCycleTicket(w, first);
      const ranBefore = w.calls.length;

      const { handle } = await redoFrom(env, first, input(), before, `cr/${DESIGN}`, {
        taskQueue: QUEUE,
      });
      const parked = await settledAt(
        handle,
        w.states,
        (state) => state.generation === 1 && atReviewerTicket(state),
      );

      const rerun = w.calls.slice(ranBefore);
      // The design ran again once, as a first turn (no reviewer comments), then the gate asked
      // its check and its reviewer again, both at cycle 1.
      expect(kinds(rerun)).toEqual([`${DESIGN}@1`, `${CHECK}@1`, `${REVIEWER}@1`]);
      expect(rerun[0]?.priorComments ?? []).toEqual([]);
      for (const call of rerun.filter((c) => VALIDATORS.has(c.activityType)))
        expect(keyOf(call), call.activityType).toMatch(/\/cycle-1$/);
      // A new ticket, and the park waits on it alone.
      expect(w.tickets).toHaveLength(2);
      expect(w.tickets[1]).not.toBe(w.tickets[0]);
      expect(parked.position.cycle).toBe(1);
      expect(parked.park?.sourceRef).toEqual({ kind: 'ticket', id: w.tickets[1] });
      expect(parked.park?.sourceRefs ?? []).not.toContainEqual({
        kind: 'ticket',
        id: w.tickets[0],
      });
      await handle.terminate('done');
    });
  }, 30_000);

  it('redo of the gate in flight: the redone round’s validators all start at cycle 1', async () => {
    await scenario(async ({ env, w, first }) => {
      const before = await toSecondCycleTicket(w, first);
      const ranBefore = w.calls.length;

      const { handle } = await redoFrom(env, first, input(), before, 'cr/design_review', {
        taskQueue: QUEUE,
      });
      const parked = await settledAt(
        handle,
        w.states,
        (state) => state.generation === 1 && atReviewerTicket(state),
      );

      const rerun = w.calls.slice(ranBefore);
      // The gate, not the design, runs again: its round from the start, every validator at
      // cycle 1, the design kept as it was.
      expect(rerun.some((call) => call.activityType === DESIGN)).toBe(false);
      expect(kinds(rerun)).toEqual([`${CHECK}@1`, `${REVIEWER}@1`]);
      for (const call of rerun) expect(keyOf(call), call.activityType).toMatch(/\/cycle-1$/);
      expect(parked.position.cycle).toBe(1);
      expect(parked.steps[`cr/${DESIGN}`]).toEqual(before.steps[`cr/${DESIGN}`]);
      expect(parked.park?.sourceRef).toEqual({ kind: 'ticket', id: w.tickets[1] });
      await handle.terminate('done');
    });
  }, 30_000);

  it('redo of the design past its review: the design runs again, the final review asks again on a new ticket, approved, completed', async () => {
    await scenario(async ({ env, w, first }) => {
      await toSecondCycleTicket(w, first);
      await decide(first, REVIEWER, 'approved');
      const before = await settledAt(first, w.states, atFinalTicket);
      expect(before.park?.sourceRef).toEqual({ kind: 'ticket', id: w.tickets[1] });
      const ranBefore = w.calls.length;

      const { handle } = await redoFrom(env, first, input(), before, `cr/${DESIGN}`, {
        taskQueue: QUEUE,
      });
      // The design first, then its review asks again (cycle 1, a new ticket).
      await settledAt(handle, w.states, (s) => s.generation === 1 && atReviewerTicket(s));
      expect(kinds(w.calls.slice(ranBefore))).toEqual([
        `${DESIGN}@1`,
        `${CHECK}@1`,
        `${REVIEWER}@1`,
      ]);
      await decide(handle, REVIEWER, 'approved');
      // On to the final review, which asks again on a new ticket.
      const final = await settledAt(
        handle,
        w.states,
        (s) => s.generation === 1 && atFinalTicket(s),
      );
      expect(w.tickets).toHaveLength(4);
      expect(new Set(w.tickets).size).toBe(4);
      expect(final.park?.sourceRef).toEqual({ kind: 'ticket', id: w.tickets[3] });
      await decide(handle, FINAL, 'approved');
      expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      expect(kinds(w.calls.slice(ranBefore))).toEqual([
        `${DESIGN}@1`,
        `${CHECK}@1`,
        `${REVIEWER}@1`,
        `${FINAL}@1`,
      ]);
      expect(w.states.at(-1)).toMatchObject({
        generation: 1,
        lifecycle: { kind: 'terminal', outcome: 'completed' },
      });
    });
  }, 30_000);
});
