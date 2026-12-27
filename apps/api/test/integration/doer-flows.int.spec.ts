import { describe, expect, it } from 'vitest';
import { seatOf } from '../../src/agent-execution/core/domain/session-anchor.js';
import { assertTurnEvidence } from '../../src/change-requests/core/doer-flows/doer-review-and-do/evidence.js';
import { doerFlowOf } from '../../src/change-requests/core/doer-flows/shared/registry.js';
import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs/execution.js';
import { fixtureLevel } from '../_helpers/fixture-level/level.js';

const producer = fixtureLevel.doer;
const reviewer = 'fixture_review_l3';
const selection = { name: 'doer-review-and-do' } as const;
const flow = doerFlowOf(selection);
const candidate = {
  id: 'v0',
  agentId: 'P',
  activityType: producer,
  status: 'success',
  inputData: {},
  outputData: {},
};
function reviewInput(turn: number): ExecuteActivityInput {
  const seat = flow.reviewer({
    turn,
    producer,
    reviewers: [reviewer],
  });
  if (!seat) throw new Error('review missing');
  return {
    correlationId: 'correlation',
    changeRequestId: 'cr',
    activityType: reviewer,
    cycle: turn,
    reviewed: { level: fixtureLevel.id, recordId: 'v0' },
    flowTurn: { ...seat, role: 'review' },
  };
}
const first = reviewInput(1);
const verdict = {
  ...candidate,
  id: 'review1',
  activityType: reviewer,
  agentId: 'R',
  inputData: { reviewed: first.reviewed, flowTurn: first.flowTurn },
  outputData: { reviewAndDo: true },
};
function repairInput(): ExecuteActivityInput {
  if (!first.flowTurn) throw new Error('missing fresh reviewer');
  return {
    changeRequestId: 'cr',
    correlationId: 'correlation',
    cycle: 2,
    activityType: producer,
    flowTurn: { ...first.flowTurn, role: 'publish', revisionId: verdict.id },
  };
}
describe('turn evidence', () => {
  it('only permits the original reviewer to submit this revision', () => {
    expect(() => {
      assertTurnEvidence(first, 'R', candidate, null);
    }).not.toThrow();
    expect(() => {
      assertTurnEvidence(repairInput(), 'R', candidate, verdict);
    }).not.toThrow();
    expect(() => {
      assertTurnEvidence(repairInput(), 'Q', candidate, verdict);
    }).toThrow(/reviewer/);
    expect(() => {
      assertTurnEvidence(repairInput(), 'R', candidate, {
        ...verdict,
        outputData: { decision: 'approved' },
      });
    }).toThrow();
    expect(() => {
      assertTurnEvidence(repairInput(), 'R', { ...candidate, id: 'v1' }, verdict);
    }).toThrow(/stale/);
  });
  it('lets the author of the candidate review it', () => {
    expect(() => {
      assertTurnEvidence(first, 'P', candidate, null);
    }).not.toThrow();
  });
  it('rejects absent, stale and failed candidates', () => {
    expect(() => {
      assertTurnEvidence(first, 'R', null, null);
    }).toThrow();
    expect(() => {
      assertTurnEvidence(first, 'R', { ...candidate, id: 'v1' }, null);
    }).toThrow();
    expect(() => {
      assertTurnEvidence(first, 'R', { ...candidate, deliveryError: 'not saved' }, null);
    }).toThrow();
  });
  it('keeps distinct seats across review, correction and fresh review', () => {
    const seats = [first, repairInput(), reviewInput(2), reviewInput(3)].map((input) =>
      seatOf({
        changeRequestId: 'cr',
        workflowStepId: 'gate',
        runStepId: input.activityType,
        phaseId: null,
        cycle: input.cycle ?? null,
        activityType: input.activityType,
        member: null,
      }),
    );
    expect(new Set(seats.map((s) => JSON.stringify(s))).size).toBe(4);
  });
});
