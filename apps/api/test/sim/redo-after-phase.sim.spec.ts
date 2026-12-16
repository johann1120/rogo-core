// A redo to a CR-level step while a phase is in flight files the re-run steps at CR level (the
// prod CR-1 bug, 2026-09-24): phase 1 parked on its code review, the operator redid
// `release_planner`, and the planner and its review re-ran under phase 1's id — `phase_id` set, a
// `phase-1--…` step key — so the step rail, which reads CR-level records, kept showing the old run.
//
// On the real v9 CR workflow under @temporalio/testing with scripted activities: generation 0 runs
// into phase 1 and parks on the phase's code review (a Human reviewer's ticket); the redo
// terminates it and starts generation 1 from `cr/release_planner` (`_redo.ts`), with the phase
// rows the redo supersedes superseded (`applyRedoEffects`, as `prepareRedo` does). The release
// planner runs again with no phase, the phases are made again, and the phase steps run again
// under a phase — parking on a new code review ticket. Approved through both phases, the final
// review runs at CR level again.
//
// Moved from `test/e2e/redo-after-phase.e2e.spec.ts`.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { SystemResultOutput } from '../../src/change-requests/core/domain/activity-output.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { decide } from './_human.js';
import { registerPhaseWorld } from './_phases.js';
import { redoFrom, settledAt } from './_redo.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'redo-after-phase';
const QUEUE = 'redo-after-phase';
const REVIEWER = 'code_review_l1';
const CHECK = 'local_verification';
const PLANNER_OUTPUT = { phases: [{ name: 'One' }, { name: 'Two' }] };

function activity(id: string, stepIndex: number): WorkflowStepRow {
  return { id, stepIndex, kind: 'activity', activityType: id, nextStepIndex: null, config: {} };
}

function input(): CrWorkflowInput {
  const definition = {
    id: CR,
    name: CR,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [
      activity('release_planner', 0),
      {
        id: 'implementation',
        stepIndex: 1,
        kind: 'child_workflow' as const,
        activityType: null,
        nextStepIndex: null,
        config: { workflowKind: 'phase' as const, statusOnEntry: 'implementation' as const },
      },
      activity('cr_reviewer', 2),
    ],
  };
  return {
    changeRequestId: CR,
    correlationId: CR,
    definition,
    phaseDefinition: {
      ...definition,
      kind: 'phase',
      steps: [
        activity('phase_planner', 0),
        activity('developer', 1),
        {
          id: 'code_review',
          stepIndex: 2,
          nextStepIndex: null,
          kind: 'gate_cycle',
          activityType: null,
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: [CHECK, REVIEWER],
            validatorRoles: { [CHECK]: 'local_check', [REVIEWER]: 'reviewer' },
            maxCycles: 3,
            maxCheckFailures: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
            onExhausted: 'block',
          },
        },
      ],
    },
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

// What a headless step delivers: the planner its phases, the check a pass, the rest a summary.
function outputOf(activityType: string): SystemResultOutput {
  if (activityType === 'release_planner')
    return { shape: 'system_result', summary: 'two phases', ...PLANNER_OUTPUT };
  if (activityType === CHECK)
    return { shape: 'system_result', summary: 'checks pass', decision: 'approved' };
  return { shape: 'system_result', summary: activityType };
}

function execute(call: ExecuteActivityFnInput, tickets: string[]): ExecuteActivityFnResult {
  const activityRecordId = call.recordId ?? 'unallocated';
  if (call.activityType === REVIEWER) {
    const ticketId = `ticket-${String(tickets.length + 1)}`;
    tickets.push(ticketId);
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
            phaseId: call.phaseId ?? null,
            activityType: call.activityType,
            stepKey: call.stepId ?? call.activityType,
          },
        },
      },
    };
  }
  return {
    activityRecordId,
    result: {
      status: 'success',
      outputData: outputOf(call.activityType),
      artifacts: [],
    },
  };
}

const atCodeReview = (state: CrProgressState): boolean =>
  state.park?.kind === 'verdict_wait' && state.position.phaseId !== null;

describe('a redo to a CR-level step while a phase is in flight (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('re-runs release_planner at CR level, not under the parked phase; the phase steps run under a phase again; the final review at CR level', async () => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const calls: ExecuteActivityFnInput[] = [];
    const states: CrProgressState[] = [];
    const tickets: string[] = [];
    const world = registerPhaseWorld({ crId: CR, plannerOutput: PLANNER_OUTPUT, calls });
    const workflowInput = input();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
        workflowBundle: bundle,
        activities: {
          ...world.activities,
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
            world.store.crProjections.set(state.crId, {
              state: structuredClone(state),
              generation: state.generation,
              seq: state.seq,
              updatedAt: new Date().toISOString(),
            });
          },
          executeActivityFn: (call: ExecuteActivityFnInput) => {
            calls.push(structuredClone(call));
            return Promise.resolve(execute(call, tickets));
          },
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const first = await env.client.workflow.start(crWorkflow, {
          args: [workflowInput],
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
        });
        // Generation 0 parks INSIDE phase 1, on its code review's ticket.
        const before = await settledAt(first, states, atCodeReview);
        const [phase1] = before.phases.map((phase) => phase.id);
        expect(before.position.phaseId).toBe(phase1);
        expect(calls.find((call) => call.activityType === REVIEWER)?.phaseId).toBe(phase1);
        const ranBefore = calls.length;

        const { handle } = await redoFrom(env, first, workflowInput, before, 'cr/release_planner', {
          taskQueue: QUEUE,
          async beforeStart(seed, effects) {
            // The seed the run starts from sits at CR level, and the redo supersedes the phases.
            expect(seed.position.phaseId).toBeNull();
            world.store.crProjections.set(CR, {
              state: structuredClone(seed),
              generation: seed.generation,
              seq: seed.seq,
              updatedAt: new Date().toISOString(),
            });
            const request = await world.requests.create({
              changeRequestId: CR,
              stepIndex: 0,
              phaseId: null,
              stepKey: 'release_planner',
              label: 'Release planner',
              instructions: null,
              updateBase: false,
              replaces: {},
              requestedBy: 'operator',
            });
            await world.phases.applyRedoEffects(CR, {
              supersededPhaseIds: effects.supersededPhaseIds,
              resetPhaseIds: effects.resetPhaseIds,
              owner: {
                requestId: request.id,
                generation: seed.generation,
                executionEpoch: seed.executionEpoch,
                seq: seed.seq,
                targetStepKey: 'cr/release_planner',
              },
            });
          },
        });
        const after = await settledAt(
          handle,
          states,
          (state) => state.generation === 1 && atCodeReview(state),
        );

        const rerun = calls.slice(ranBefore);
        // The release planner ran again, at CR level: no phase, its CR step id. The executor files
        // a record's `phase-<n>--…` key from the phase the call names (`resolve-step-id.ts`), so
        // no phase here is what keeps it off the parked phase.
        const planner = rerun[0];
        expect(planner?.activityType).toBe('release_planner');
        expect(planner?.phaseId).toBeUndefined();
        expect(planner?.stepId).toBe('release_planner');
        // Every phase step ran again under a phase, and the code review asks again on a new
        // ticket, from a phase.
        const phaseSteps = rerun.slice(1);
        expect(phaseSteps.map((call) => call.activityType)).toEqual([
          'phase_planner',
          'developer',
          CHECK,
          REVIEWER,
        ]);
        const phaseNow = after.phases[0]?.id;
        for (const call of phaseSteps) expect(call.phaseId, call.activityType).toBe(phaseNow);
        expect(after.position.phaseId).toBe(phaseNow);
        expect(after.park?.stepKey).toBe(`phase:${String(phaseNow)}/code_review`);
        expect(tickets).toHaveLength(2);
        expect(after.park?.sourceRef).toEqual({ kind: 'ticket', id: tickets[1] });

        // On to the end: both phases' reviews approved, the final review runs back at CR level.
        const phase2 = after.phases[1]?.id ?? null;
        await decide(handle, REVIEWER, 'approved');
        await settledAt(
          handle,
          states,
          (state) => atCodeReview(state) && state.position.phaseId === phase2,
        );
        await decide(handle, REVIEWER, 'approved');
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
        const reviewer = calls.at(-1);
        expect(reviewer?.activityType).toBe('cr_reviewer');
        expect(reviewer?.phaseId).toBeUndefined();
      });
    } finally {
      world.reset();
      await env.teardown();
    }
  }, 30_000);
});
