// A phase-level human code review (Phase 9b), on the real v9 CR workflow under
// @temporalio/testing with scripted activities. The phase's code review gate runs its reviewer
// `code_review_l1`, a Human: it opens a ticket and returns `waiting` with a PHASE-scoped slot
// (`slot.phaseId` = the phase). The run parks on that phase's step; the person's verdict reaches
// it by naming the phase step's key in its position (the v9 form of "the verdict carries
// phaseId"): one naming the CR-level step is refused. The approval wakes the phase, the phase
// completes, and the CR completes.
//
// Moved from `test/e2e/phase-human-review.e2e.spec.ts` (its workflow part). The ticket row's
// `phase_id` is `test/integration/human-loop.int.spec.ts`; committing the code_review result file
// as the approval is `test/integration/reconcile-ticket.int.spec.ts`.

import { fileURLToPath } from 'node:url';
import type { CrProgressState, CrStateInput } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { SystemResultOutput } from '../../src/change-requests/core/domain/activity-output.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { decide } from './_human.js';
import { registerPhaseWorld } from './_phases.js';
import { settledAt } from './_redo.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'phase-human-review';
const QUEUE = 'phase-human-review';
const REVIEWER = 'code_review_l1';
const CHECK = 'local_verification';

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
    ],
  };
  return {
    changeRequestId: CR,
    correlationId: CR,
    definition,
    // The phase table's first three steps (`step-tables.ts` PHASE_STEPS), the code review a gate
    // with the check beside the reviewer.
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
        activity('phase_closer', 3),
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

const PLANNER_OUTPUT = { phases: [{ name: 'One' }] };

// What a headless step delivers: the planner its phases, the check a pass, the rest a summary.
function outputOf(activityType: string): SystemResultOutput {
  if (activityType === 'release_planner')
    return { shape: 'system_result', summary: 'one phase', ...PLANNER_OUTPUT };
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
          // The phase-scoped slot the Human agent's ticket names.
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

describe('a phase-level human review (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('the phase parks on the phase-scoped ticket; the verdict naming the phase step wakes it; the CR completes', async () => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const calls: ExecuteActivityFnInput[] = [];
    const states: CrProgressState[] = [];
    const tickets: string[] = [];
    const world = registerPhaseWorld({ crId: CR, plannerOutput: PLANNER_OUTPUT, calls });
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
        workflowBundle: bundle,
        activities: {
          ...world.activities,
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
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
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input()],
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
        });
        const parked = await settledAt(handle, states, (s) => s.park?.kind === 'verdict_wait');
        const phaseId = parked.phases[0]?.id;
        if (phaseId === undefined) throw new Error('no phase was made');

        // The reviewer ran inside the phase, and the run waits there: the phase in flight, the
        // park on the phase's gate step, waiting on the reviewer's ticket.
        const review = calls.find((call) => call.activityType === REVIEWER);
        expect(review?.phaseId).toBe(phaseId);
        expect(parked.position.phaseId).toBe(phaseId);
        expect(parked.position.phaseStepKey).toBe(`phase:${phaseId}/code_review`);
        expect(parked.park).toMatchObject({
          kind: 'verdict_wait',
          stepKey: `phase:${phaseId}/code_review`,
          allowedInputs: ['verdict', 'redo'],
          sourceRef: { kind: 'ticket', id: 'ticket-1' },
        });
        expect(parked.phases[0]?.status).toBe('in_progress');

        // A verdict that names the CR-level step instead of the phase's does not reach the slot.
        const misplaced: CrStateInput = {
          id: 'verdict-at-cr-level',
          kind: 'verdict',
          activityType: REVIEWER,
          outcome: 'approved',
          source: { kind: 'ticket', id: 'ticket-1' },
          generation: parked.generation,
          parkId: parked.park?.id ?? null,
          position: {
            stepKey: parked.position.crStepKey,
            cycle: parked.position.cycle,
            seq: parked.seq,
          },
        };
        expect(
          await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
            args: [misplaced],
          }),
        ).toMatchObject({ accepted: false, reason: 'position_mismatch' });

        // The verdict at the phase step (`decide` names the run's current step key, as the ticket's
        // resolve route does).
        await decide(handle, REVIEWER, 'approved');
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      });
    } finally {
      world.reset();
      await env.teardown();
    }

    // The phase ran past its review — the reviewer asked once, the closer after it — and the CR
    // completed with its phase completed.
    expect(calls.map((call) => [call.activityType, call.phaseId ?? null])).toEqual([
      ['release_planner', null],
      ['phase_planner', expect.any(String)],
      ['developer', expect.any(String)],
      [CHECK, expect.any(String)],
      [REVIEWER, expect.any(String)],
      ['phase_closer', expect.any(String)],
    ]);
    expect(tickets).toEqual(['ticket-1']);
    const final = states.at(-1);
    expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    expect(final?.phases.map((phase) => phase.status)).toEqual(['completed']);
    expect((await world.phases.findByCrId(CR)).map((phase) => phase.status)).toEqual(['completed']);
  }, 30_000);
});
