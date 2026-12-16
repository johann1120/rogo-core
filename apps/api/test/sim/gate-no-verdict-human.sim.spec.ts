// A validator that produced NO VERDICT is not a rejection (review-gate-robustness Phase 1), with a
// person at the design gate, on the REAL `crWorkflow` and the REAL default CR definition: the
// person abandons cycle 1's ticket (`abandoned` maps to a failed step), the gate parks
// `no_verdict` with the reason "<validator> produced no verdict: human abandoned the task", keeps
// cycle 1 and its one charged review, and never wakes the producer. Resume retries that same round
// on a NEW ticket; the person approves and the run completes, the architect never run again.
//
// Moved from test/e2e/gate-no-verdict-human (_plans/e2e-to-integration-tests/inventory.md). The
// generic no_verdict park/resume is cr-state-park-matrix.sim's; this is the person's path. The
// record's `failed` row and the snapshot route are integration/snapshot-problem's.

import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { freezeGateValidatorRoles } from '../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { problemOf } from '../../src/shared/core/domain/problem.js';
import {
  bundleCr,
  type CrRun,
  crInput,
  decide,
  delivered,
  runCr,
  ticketFor,
  untilState,
  untilTicket,
} from './_human.js';
import { readV9Evidence, signalV9, v9Snapshot } from './_v9.js';

const CR_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('cr'));
const PHASE_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('phase'));
// The design review's reviewer at assurance level 1, held by a person.
const REVIEWER = 'design_review_l1';

function pipeline(call: ExecuteActivityFnInput) {
  if (call.activityType === 'design_triage')
    return delivered(call, {
      summary: 'Design triage: minimal',
      depth: 'minimal',
      assuranceLevel: 1,
    });
  if (call.activityType === REVIEWER) return ticketFor(call);
  return delivered(call);
}
const count = (run: CrRun, type: string) =>
  run.calls.filter((call) => call.activityType === type).length;

describe('design gate, a person who produced no verdict (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it('abandon → parks with the reason, the producer does not run → resume → approve → completed', async () => {
    const input = crInput('no-verdict-human', CR_DEFINITION, PHASE_DEFINITION);
    const run = await runCr(bundle, {
      input,
      execute: pipeline,
      drive: async (handle, live) => {
        const initial = await untilTicket(handle, REVIEWER);
        const initialPark = initial.state.park;
        if (initialPark === null) throw new Error('the reviewer has no park');
        const gateKey = initialPark.stepKey;
        const initialGate = new Map(Object.entries(initial.state.gates)).get(gateKey);
        expect(initialGate).toMatchObject({
          cycle: 1,
          reviewRounds: 1,
          reviewStartedCycle: 1,
          checkFailures: 0,
        });
        const firstCall = live.calls.findLast((call) => call.activityType === REVIEWER);
        expect(firstCall?.cycle).toBe(1);
        const architectRuns = count(live, 'solution_architect');

        await decide(handle, REVIEWER, 'abandoned', { comments: 'stepping away' });

        // A park of its own, distinct from the verdict wait before it.
        const blocked = await untilState(handle, (state) => state.park?.kind === 'no_verdict');
        expect(blocked.generation).toBe(initial.state.generation);
        expect(blocked.lifecycle).toEqual({ kind: 'active' });
        expect(blocked.park?.id).not.toBe(initialPark.id);
        // The snapshot's park names the attempt it parked on, read by placement (8.4).
        const snapshot = v9Snapshot(live.env.nativeConnection, blocked);
        expect(snapshot.park).toMatchObject({
          kind: 'no_verdict',
          stepKey: gateKey,
          cycle: 1,
          recordIds: [firstCall?.recordId],
          reasonRef: { kind: 'event' },
        });
        const reasonRef = blocked.park?.reasonRef;
        if (!reasonRef) throw new Error('the park has no reason');
        const view = projectionStatus(
          {
            state: snapshot,
            generation: blocked.generation,
            seq: blocked.seq,
            updatedAt: new Date().toISOString(),
          },
          { cr: input.definition, phase: input.phaseDefinition },
          { reason: readV9Evidence(live.env.nativeConnection, reasonRef.id) },
        );
        expect(
          problemOf({
            view,
            records: live.calls.flatMap((call) =>
              call.recordId === undefined
                ? []
                : [
                    {
                      id: call.recordId,
                      phaseId: null,
                      activityType: call.activityType,
                      status: call === firstCall ? 'failed' : 'success',
                      createdAt: new Date(),
                    },
                  ],
            ),
            baseConflict: null,
          }),
        ).toMatchObject({
          kind: 'blocked',
          reason: `${REVIEWER} produced no verdict: human abandoned the task`,
          activityType: REVIEWER,
          activityRecordId: firstCall?.recordId,
          overridable: false,
        });
        const retainedBudget = {
          cycle: 1,
          reviewRounds: 1,
          reviewStartedCycle: 1,
          checkFailures: 0,
          roundAllowance: initialGate?.roundAllowance,
          baseRoundAllowance: initialGate?.baseRoundAllowance,
          checkAllowance: initialGate?.checkAllowance,
        };
        expect(new Map(Object.entries(blocked.gates)).get(gateKey)).toMatchObject(retainedBudget);
        // No new cycle, no author retry, nobody asked again until Resume.
        expect(count(live, 'solution_architect')).toBe(architectRuns);
        expect(count(live, REVIEWER)).toBe(1);

        // Resume retries the same charged round and cycle, on a new ticket.
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
        const retried = await untilTicket(handle, REVIEWER, { after: initial.ticketId });
        const secondCall = live.calls.findLast((call) => call.activityType === REVIEWER);
        expect(secondCall?.cycle).toBe(1);
        expect(secondCall?.recordId).not.toBe(firstCall?.recordId);
        expect(retried.state.generation).toBe(blocked.generation);
        expect(retried.state.seq).toBeGreaterThan(blocked.seq);
        expect(retried.state.park?.id).not.toBe(blocked.park?.id);
        expect(retried.state.park).toMatchObject({
          kind: 'verdict_wait',
          stepKey: gateKey,
          cycle: 1,
          sourceRef: { kind: 'ticket', id: retried.ticketId },
        });
        expect(new Map(Object.entries(retried.state.gates)).get(gateKey)).toMatchObject(
          retainedBudget,
        );
        expect(count(live, 'solution_architect')).toBe(architectRuns);

        await decide(handle, REVIEWER, 'approved');
        return { architectRuns, generation: blocked.generation, seq: retried.state.seq };
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    const final = run.states.at(-1);
    expect(final?.generation).toBe(run.driven.generation);
    expect(final?.seq).toBeGreaterThan(run.driven.seq);
    expect(final?.park).toBeNull();
    expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    expect(count(run, 'solution_architect')).toBe(run.driven.architectRuns);
  });
});
