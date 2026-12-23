// An escaped defect routed to a design correction with its own allowance (verified-review-cycle
// 7.2): the pure halves. `reopenDesignCorrection` with `ownAllowance` raises each reopened gate's
// `roundAllowance` past the rounds it spent — never resetting `reviewRounds` — sized to the
// correction's scope; `planDesignCorrection` routes a design gate's outstanding escapes (5.7) beside
// a plan round's findings or alone; `outstandingEscapesOf` reads which escapes are still owed one.
// The workflow side (the marker, park or revise) is `test/sim/escaped-defect-correction.sim.spec.ts`.

import type { CrProgressGate, CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  type EscapedDesignEntry,
  planDesignCorrection,
} from '../../../src/change-requests/core/review-protocol/design-correction.js';
import { decodeDesignCorrectionBatch } from '../../../src/change-requests/core/review-protocol/design-correction-evidence.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { outstandingEscapesOf } from '../../../src/change-requests/core/review-protocol/outstanding-escapes.js';
import {
  correctionAllowanceOf,
  reopenDesignCorrection,
} from '../../../src/change-requests/core/state/reopen-design-correction.js';
import { mutateCrState } from '../../../src/change-requests/core/state/transition.js';
import { StateRuntime } from '../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';

const definition = buildDefaultDefinition('cr');
const DESIGN_GATE = 'cr/default-cr-5';
const PLAN_GATE = 'cr/default-cr-8';

function gate(over: Partial<CrProgressGate>): CrProgressGate {
  return {
    cycle: 1,
    at: 'validators',
    reviewRounds: 1,
    checkFailures: 0,
    roundAllowance: 1,
    baseRoundAllowance: 1,
    checkAllowance: 5,
    reviewReservedCycle: 0,
    reviewStartedCycle: 1,
    checkFailedCycle: 0,
    exhaustedBudget: null,
    exhaustedResumeAt: null,
    decisions: {},
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
    ...over,
  };
}

const deliveries = definition.steps.flatMap((row) =>
  row.kind === 'activity' &&
  ['solution_architect', 'detailed_design', 'release_planner'].includes(row.activityType)
    ? [
        {
          stepKey: `cr/${row.id}`,
          activityType: row.activityType,
          recordId: `${row.activityType}-accepted`,
          payloadDigest: 'a'.repeat(64),
          ledgerDigest: 'b'.repeat(64),
        },
      ]
    : [],
);

function detailEntry(over: Partial<Extract<FailedEntry, { source: 'reviewer' }>> = {}) {
  return {
    source: 'reviewer' as const,
    reviewer: 'plan_review_l2',
    producer: 'detailed_design',
    obligationId: 'check.side-effects#3',
    ledgerDigest: 'b'.repeat(64),
    deliveryRecordId: 'detailed_design-accepted',
    reason: 'No recovery for the crash after the write.',
    toHold: 'Recovery named in `claim:k2`.',
    anchor: 'P1',
    findingId: 'c1',
    target: 'P1.S2',
    ...over,
  };
}

const escaped = (over: Partial<Extract<FailedEntry, { source: 'reviewer' }>> = {}) =>
  ({
    reviewRecordId: 'detailed-review-round-2',
    entry: detailEntry({
      reviewer: 'detailed_design_review_l2',
      obligationId: 'check.side-effects#1',
      // Recorded on the round-2 delivery; the accepted one came after it.
      deliveryRecordId: 'detailed-design-round-2',
      ledgerDigest: 'c'.repeat(64),
      anchor: 'detailed-design#narrative',
      findingId: 'c9',
      target: 'narrative side-effects',
      ...over,
    }),
  }) satisfies EscapedDesignEntry;

// CR-15's state at the plan gate: the detailed-design gate passed having spent its every round,
// the plan gate in its first round.
function cr15(budgets: { design: Partial<CrProgressGate>; plan: Partial<CrProgressGate> }) {
  return {
    [DESIGN_GATE]: gate({ outcome: 'passed', ...budgets.design }),
    [PLAN_GATE]: gate(budgets.plan),
  };
}

function plan(
  input: { rejected?: FailedEntry[]; escapes?: EscapedDesignEntry[] },
  budgets = cr15({ design: {}, plan: {} }),
) {
  return planDesignCorrection({
    definition,
    definitionHash: 'frozen',
    generation: 0,
    gateStepKey: PLAN_GATE,
    cycle: 1,
    rejected:
      input.rejected === undefined
        ? []
        : [
            {
              validator: 'plan_review_l2',
              recordId: 'plan-review-1',
              outputData: { failedList: input.rejected },
            },
          ],
    deliveries,
    oldPhaseIds: [],
    assurance: { level: 2, pinned: false, oneWayDoor: false },
    budgets,
    ...(input.escapes !== undefined && { escapes: input.escapes }),
  });
}

describe('the correction’s own allowance (verified-review-cycle 7.2)', () => {
  it('raises roundAllowance past the spent rounds by the scope, at most the base; never lowers it', () => {
    // One entry: a review of the fix and one more — the base allows it.
    expect(
      correctionAllowanceOf({ reviewRounds: 5, roundAllowance: 5, baseRoundAllowance: 5 }, 1),
    ).toBe(7);
    // Capped at the base allowance.
    expect(
      correctionAllowanceOf({ reviewRounds: 1, roundAllowance: 1, baseRoundAllowance: 1 }, 3),
    ).toBe(2);
    // A producer that runs again whole: a whole review again, the base.
    expect(
      correctionAllowanceOf({ reviewRounds: 2, roundAllowance: 3, baseRoundAllowance: 3 }, null),
    ).toBe(5);
    // An allowance already above it (a grant) is kept.
    expect(
      correctionAllowanceOf({ reviewRounds: 1, roundAllowance: 9, baseRoundAllowance: 3 }, 1),
    ).toBe(9);
  });

  it('CR-15: the reopened detailed-design gate no longer inherits its spent allowance — reviewRounds kept, the counters’ invariants hold', () => {
    const budgets = cr15({
      design: { reviewRounds: 5, roundAllowance: 5, baseRoundAllowance: 5, cycle: 5 },
      plan: { reviewRounds: 1, roundAllowance: 5, baseRoundAllowance: 5 },
    });
    const batch = plan({ rejected: [detailEntry()] }, budgets);
    if (batch === null) throw new Error('no correction batch');
    const state = preparedState(batch, budgets);
    const inherited = reopenDesignCorrection(state, batch);
    const own = reopenDesignCorrection(state, batch, { ownAllowance: true });
    // Before the marker: 5 of 5 spent — the correction's first review parks it (what parked CR-15).
    expect(gateOf(inherited, DESIGN_GATE)).toMatchObject({ reviewRounds: 5, roundAllowance: 5 });
    // With it: its own two rounds on top of the five spent.
    expect(gateOf(own, DESIGN_GATE)).toMatchObject({
      reviewRounds: 5,
      roundAllowance: 7,
      cycle: 6,
    });
    // The plan gate re-reviews a planner that runs again whole: its base on top.
    expect(gateOf(own, PLAN_GATE)).toMatchObject({ reviewRounds: 1, roundAllowance: 6 });
    // And the reopened state passes the counters' invariants as a further transition.
    expect(() =>
      mutateCrState(own, (candidate) => {
        candidate.seq += 0;
      }),
    ).not.toThrow();
  });
});

describe('escapes routed to a design correction (verified-review-cycle 7.2)', () => {
  it('routes a design gate’s outstanding escape alone, on an approved plan round, re-stamped on the accepted base', () => {
    const batch = plan({ escapes: [escaped()] });
    expect(batch).not.toBeNull();
    expect(batch?.originalFailedList).toEqual([
      {
        ...escaped().entry,
        deliveryRecordId: 'detailed_design-accepted',
        ledgerDigest: 'b'.repeat(64),
      },
    ]);
    expect(batch?.entries).toEqual([
      expect.objectContaining({ sourceReviewRecordId: 'detailed-review-round-2' }),
    ]);
    expect(batch?.targets.map((target) => [target.activityType, target.reviewGateKey])).toEqual([
      ['detailed_design', DESIGN_GATE],
    ]);
    expect(batch?.producer.entryIndexes).toEqual([]);
    // The durable evidence decodes with its target (and a plan reviewer's target too).
    expect(decodeDesignCorrectionBatch(structuredClone(batch)).originalFailedList).toEqual(
      batch?.originalFailedList,
    );
  });

  it('beside a rejected plan round’s findings; a concern the plan round names already is not routed twice', () => {
    const both = plan({ rejected: [detailEntry()], escapes: [escaped()] });
    expect(
      both?.originalFailedList.map((entry) => entry.source === 'reviewer' && entry.obligationId),
    ).toEqual(['check.side-effects#3', 'check.side-effects#1']);
    const same = plan({
      rejected: [detailEntry({ obligationId: 'check.side-effects#1' })],
      escapes: [escaped()],
    });
    expect(same?.originalFailedList).toHaveLength(1);
    // No escapes, no design entry: the ordinary planner revise, as before.
    expect(plan({ rejected: [detailEntry({ producer: 'release_planner' })] })).toBeNull();
    expect(plan({})).toBeNull();
  });
});

describe('the outstanding escapes (verified-review-cycle 7.2, durable handoff)', () => {
  let at = Date.parse('2026-11-04T10:00:00.000Z');
  const record = (
    id: string,
    activityType: string,
    inputData: Record<string, unknown>,
    outputData: Record<string, unknown> | null,
  ): ActivityRecordRow => {
    at += 60_000;
    return {
      id,
      changeRequestId: 'cr',
      phaseId: null,
      activityType,
      agentId: 'agent',
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData,
      outputData,
      errorMessage: null,
      correlationId: null,
      startedAt: new Date(at),
      completedAt: new Date(at),
      createdAt: new Date(at),
      updatedAt: new Date(at),
    };
  };
  const producers = new Set(['solution_architect', 'detailed_design']);

  it('an escape a review recorded stays outstanding until a later delivery of its producer is handed it', () => {
    const recorded = record(
      'review-2',
      'detailed_design_review_l2',
      {},
      {
        escapedFindings: [escaped().entry],
      },
    );
    expect(outstandingEscapesOf([recorded], producers)).toEqual([
      { entry: escaped().entry, reviewRecordId: 'review-2' },
    ]);
    // The correction's delivery was handed it (re-stamped on its base: the concern is the same).
    const corrected = record(
      'detail-corrected',
      'detailed_design',
      {
        failedList: [
          { ...escaped().entry, deliveryRecordId: 'other', ledgerDigest: 'd'.repeat(64) },
        ],
      },
      {},
    );
    expect(outstandingEscapesOf([recorded, corrected], producers)).toEqual([]);
    // A panel member's record is not the delivery; the planner's escapes are not a design's.
    const member = record(
      'member',
      'detailed_design_review_l2',
      { panel: { role: 'member' } },
      {
        escapedFindings: [escaped().entry],
      },
    );
    expect(outstandingEscapesOf([member], producers)).toEqual([]);
    expect(outstandingEscapesOf([recorded], new Set(['solution_architect']))).toEqual([]);
  });
});

function gateIn(gates: Record<string, CrProgressGate>, key: string): CrProgressGate | undefined {
  return new Map(Object.entries(gates)).get(key);
}

function gateOf(state: CrProgressState, key: string): CrProgressGate | undefined {
  return gateIn(state.gates, key);
}

function noIo(): Promise<never> {
  return Promise.reject(new Error('no I/O in this spec'));
}

// A state at the plan gate holding the batch prepared (as `resumeDesignCorrection` reopens it).
function preparedState(
  batch: NonNullable<ReturnType<typeof plan>>,
  budgets: Record<string, CrProgressGate>,
): CrProgressState {
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    definitionHash: 'frozen',
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'r',
      repositoryName: 'r',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'c',
      customerName: 'c',
      clientId: 'c',
      clientName: 'c',
    },
  };
  const runtime = new StateRuntime(input, {
    readCrProgressFn: noIo,
    applyCrChangesFn: noIo,
    saveCrEvidenceFn: noIo,
    loadCrEvidenceFn: noIo,
    loadStepOutputsFn: noIo,
    loadCrInputFn: noIo,
    markCrInputAppliedFn: noIo,
  });
  runtime.change((state) => {
    for (const [key, step] of Object.entries(state.steps)) {
      step.status = key === PLAN_GATE ? 'running' : 'success';
      step.cycle = key === DESIGN_GATE ? (gateIn(budgets, DESIGN_GATE)?.cycle ?? 1) : 1;
      if (step.kind === 'activity')
        step.deliveryRecordRef = { kind: 'activity_record', id: `${step.activityType}-accepted` };
    }
    state.position = {
      ...state.position,
      crStepKey: PLAN_GATE,
      crStepIndex: new Map(Object.entries(state.steps)).get(PLAN_GATE)?.stepIndex ?? -1,
      activityType: null,
      cycle: 1,
      gateAt: 'validators',
    };
    for (const [key, value] of Object.entries(budgets)) Reflect.set(state.gates, key, value);
    state.designCorrection = {
      ref: { kind: 'record_bundle', id: 'batch' },
      stage: 'prepared',
      generation: state.generation,
      executionEpoch: state.executionEpoch,
      originGateKey: PLAN_GATE,
      targetKeys: batch.targets.map((target) => target.stepKey),
    };
  });
  return runtime.state;
}
