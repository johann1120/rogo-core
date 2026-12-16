// A panel member's record is never the gate's verdict nor the record a park is about
// (_plans/review-panels.md 5.1): the park banner's rejecting reviews and its record, and park
// triage's rejections, read the consolidator's record — the step's — and skip `~m<k>` runs.

import { describe, expect, it } from 'vitest';
import type { WorkflowEventType } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';
import {
  currentParkOf,
  type ProblemInputs,
  type ProblemRecord,
  problemOf,
  rejectingReviews,
} from '../../../src/shared/core/domain/problem.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

const CR = 'cr-1';
const GATE = 3; // the design review gate: solution_architect reviewed at its level
const REVIEW = 'design_review_l2';
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };

let n = 0;
function event(eventType: WorkflowEventType, at: number, eventData: Record<string, unknown>) {
  n += 1;
  return {
    id: `row-${String(n)}`,
    eventId: `cr-${CR}:${String(n)}`,
    eventType,
    changeRequestId: CR,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: CR,
    eventData,
    createdAt: new Date(at),
  } satisfies EventLogRow;
}

function producer(id: string, cycle: number, at: number): ProblemRecord {
  return {
    id,
    phaseId: null,
    activityType: 'solution_architect',
    status: 'success',
    inputData: {
      stepKey: `default-cr-${String(GATE)}--solution_architect/cycle-${String(cycle)}`,
      parameters: { cycle },
    },
    outputData: {},
    createdAt: new Date(at),
  };
}

function verdict(decision: 'approved' | 'rejected', summary: string): Record<string, unknown> {
  return { decision, payload: { summary: [summary] } };
}

function member(
  id: string,
  key: string,
  cycle: number,
  at: number,
  over: Partial<ProblemRecord> = {},
): ProblemRecord {
  return {
    id,
    phaseId: null,
    activityType: REVIEW,
    status: 'success',
    inputData: {
      stepKey: `default-cr-${String(GATE)}--${REVIEW}~${key}/cycle-${String(cycle)}`,
      parameters: { cycle },
      panel: { role: 'member', key },
    },
    outputData: verdict('rejected', `${key} says no`),
    createdAt: new Date(at),
    ...over,
  };
}

function consolidator(
  id: string,
  cycle: number,
  at: number,
  outputData: Record<string, unknown>,
): ProblemRecord {
  return {
    id,
    phaseId: null,
    activityType: REVIEW,
    status: 'success',
    inputData: {
      stepKey: `default-cr-${String(GATE)}--${REVIEW}/cycle-${String(cycle)}`,
      parameters: { cycle },
      panel: {
        role: 'consolidator',
        keys: ['m1', 'm2'],
        memberRecordIds: [],
        assignmentId: 'aa-1',
        level: 2,
      },
    },
    outputData,
    createdAt: new Date(at),
  };
}

// Cycle 1 ran the whole panel and sent the design back; cycle 2's members ran after the revise,
// m1 failed with no verdict and m2 rejected, so no consolidator ran and the gate parked.
function memberFailedInCycle2(): ProblemRecord[] {
  return [
    producer('p-1', 1, 100),
    member('m1-c1', 'm1', 1, 110),
    member('m2-c1', 'm2', 1, 120),
    consolidator('c-c1', 1, 130, verdict('rejected', 'The panel: the retry loses writes.')),
    producer('p-2', 2, 200),
    member('m1-c2', 'm1', 2, 210, { status: 'failed', outputData: null }),
    member('m2-c2', 'm2', 2, 220, { outputData: verdict('rejected', 'm2 alone, cycle 2') }),
  ];
}

function inputs(records: ProblemRecord[], events: EventLogRow[]): ProblemInputs {
  const { view } = materializeCrFixture({
    crId: CR,
    status: 'blocked',
    records,
    events,
    definition: DEFINITION,
  });
  return { view, records, baseConflict: null };
}

describe('a park over a panel', () => {
  it('a member that failed is not the record the park is about, nor its rejection the gate’s', () => {
    const events = [
      event('cr.state.changed', 300, { fromStatus: 'design_review', toStatus: 'blocked' }),
      event('cr.blocked', 310, {
        stepIndex: GATE,
        activityType: null,
        blockKind: 'error',
        reason: `${REVIEW} produced no verdict: panel member m1 failed`,
        gate: { phaseId: null, producer: 'solution_architect' },
      }),
    ];
    const given = inputs(memberFailedInCycle2(), events);
    const problem = problemOf(given);
    // The step's latest record that is not a member's: the revise turn, not m1's failed run.
    expect(problem?.activityRecordId).toBe('p-2');
    // The gate park allows Override, so it is offered (_plans/next-actions.md 4.4, intended).
    expect(problem?.overridable).toBe(true);

    // Park triage reads the gate's last verdict: the consolidator's of cycle 1, not m2's.
    const park = currentParkOf(given.view);
    if (park === null) throw new Error('no park');
    expect(rejectingReviews(given, park)).toEqual([
      {
        activityType: REVIEW,
        activityRecordId: 'c-c1',
        lists: [['The panel: the retry loses writes.']],
      },
    ]);
  });

  it('a gate that ran out of cycles names its consolidator’s rejection once, never a member’s', () => {
    const records = [
      producer('p-1', 1, 100),
      member('m1-c1', 'm1', 1, 110),
      member('m2-c1', 'm2', 1, 120, { outputData: verdict('approved', 'fine') }),
      consolidator('c-c1', 1, 130, verdict('rejected', 'Merged: the retry loses writes.')),
    ];
    const events = [
      event('cr.state.changed', 300, { fromStatus: 'design_review', toStatus: 'blocked' }),
      event('cr.gate.max_cycles', 305, {
        producer: 'solution_architect',
        validators: [REVIEW],
        accumulated: [],
        passed: false,
        mustFixOutstanding: true,
      }),
      event('cr.blocked', 310, {
        stepIndex: GATE,
        activityType: null,
        blockKind: 'error',
        reason: 'gate cycle: 1 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: null, producer: 'solution_architect' },
      }),
    ];
    const problem = problemOf(inputs(records, events));
    expect(problem?.overridable).toBe(true);
    expect(problem?.activityRecordId).toBe('c-c1');
    expect(problem?.reviews).toEqual([
      {
        activityType: REVIEW,
        activityRecordId: 'c-c1',
        lists: [['Merged: the retry loses writes.']],
      },
    ]);
  });

  it('a park on the review type itself opens on the consolidator, a failed member notwithstanding', () => {
    const records = [
      consolidator('c-c1', 1, 130, verdict('rejected', 'Merged.')),
      member('m1-c2', 'm1', 2, 210, { status: 'failed', outputData: null }),
    ];
    const events = [
      event('cr.state.changed', 300, { fromStatus: 'design_review', toStatus: 'blocked' }),
      event('cr.blocked', 310, {
        stepIndex: GATE,
        activityType: REVIEW,
        blockKind: 'error',
        reason: 'm1 hit maxTurns',
      }),
    ];
    expect(problemOf(inputs(records, events))?.activityRecordId).toBe('c-c1');
  });
});
