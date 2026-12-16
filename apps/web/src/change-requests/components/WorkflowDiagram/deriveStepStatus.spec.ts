// (step, records, phases) → node state. The rule that matters most is the
// waiting override: a human-loop activity's record flips to `success` the
// instant the ticket is *opened*, so without the override the node reads ✓
// done while the CR sits parked waiting for a person.

import { describe, expect, it } from 'vitest';

import {
  activityStep,
  childStep,
  gateStep,
  phase,
  record,
} from '../../../shared/lib/__fixtures__/snapshot';

import { deriveRecordState, deriveStepStatus } from './deriveStepStatus';

describe('activity steps', () => {
  it('is pending with no record', () => {
    expect(deriveStepStatus(activityStep(), [], [])).toBe('pending');
  });

  it('maps each record status onto a node state', () => {
    const cases: [string, string][] = [
      ['success', 'success'],
      ['failed', 'failed'],
      ['blocked', 'blocked'],
      ['in_progress', 'active'],
      ['running', 'active'],
      ['pending', 'active'],
      ['something_else', 'pending'],
    ];
    for (const [status, expected] of cases) {
      expect(deriveStepStatus(activityStep(), [record({ status })], [])).toBe(expected);
    }
  });

  it('reads the git projection before the raw status', () => {
    const invalid = record({
      status: 'success',
      outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'] } },
    });
    expect(deriveStepStatus(activityStep(), [invalid], [])).toBe('invalid');
    const ended = record({
      status: 'success',
      outputData: { deliverable: { state: 'ended', marker: { status: 'timed-out' } } },
    });
    expect(deriveStepStatus(activityStep(), [ended], [])).toBe('failed');
    expect(deriveStepStatus(activityStep(), [record({ status: 'waiting' })], [])).toBe('waiting');
  });

  // failures-always-visible 3.1: the agent's result kept, its push failed. The step and the gate
  // over it are blocked, whatever status the record carries.
  it('a success whose delivery failed is blocked, on its node and on its gate', () => {
    const pushFailed = { status: 'success', deliveryError: 'post-run: push failed' };
    expect(deriveStepStatus(activityStep(), [record(pushFailed)], [])).toBe('blocked');
    const review = record({
      ...pushFailed,
      activityType: 'design_review',
      inputData: { parameters: { cycle: 1 } },
    });
    expect(deriveStepStatus(gateStep(), [review], [])).toBe('blocked');
  });

  it('reads the latest attempt, not the first', () => {
    const records = [
      record({ id: 'a', status: 'failed', startedAt: '2026-01-01T00:00:00Z' }),
      record({ id: 'b', status: 'success', startedAt: '2026-01-01T00:05:00Z' }),
    ];
    expect(deriveStepStatus(activityStep(), records, [])).toBe('success');
    // Order in the array must not matter — sorting is by startedAt.
    expect(deriveStepStatus(activityStep(), records.toReversed(), [])).toBe('success');
  });

  it('an open ticket outranks a success record', () => {
    expect(
      deriveStepStatus(activityStep(), [record({ status: 'success' })], [], new Set(['design'])),
    ).toBe('waiting');
  });

  it('CR-10: an open ticket does NOT outrank an invalid deliverable', () => {
    const rejected = record({
      status: 'waiting',
      outputData: { deliverable: { state: 'invalid', reasons: ['missing timeout mode'] } },
    });
    expect(deriveStepStatus(activityStep(), [rejected], [], new Set(['design']))).toBe('invalid');
  });

  it('ignores records for other activity types', () => {
    expect(deriveStepStatus(activityStep(), [record({ activityType: 'planning' })], [])).toBe(
      'pending',
    );
  });
});

describe('gate_cycle steps', () => {
  it('is pending until either side has run', () => {
    expect(deriveStepStatus(gateStep(), [], [])).toBe('pending');
  });

  it('waits when any validator has an open ticket', () => {
    expect(deriveStepStatus(gateStep(), [], [], new Set(['design_review']))).toBe('waiting');
  });

  it('CR-10 at gate level: a validator whose OWN submission was invalid does not read as waiting', () => {
    const rejected = record({
      activityType: 'design_review',
      status: 'waiting',
      outputData: { deliverable: { state: 'invalid', reasons: ['malformed review'] } },
    });
    expect(deriveStepStatus(gateStep(), [rejected], [], new Set(['design_review']))).toBe(
      'invalid',
    );
  });

  it('fails and blocks ahead of anything else once the cycle has turned', () => {
    const reviewed = record({ id: 'v', activityType: 'design_review', status: 'success' });
    const rows = [reviewed, record({ id: 'x', status: 'failed' })];
    expect(deriveStepStatus(gateStep(), rows, [])).toBe('failed');
    const blocked = [reviewed, record({ id: 'x', status: 'blocked' })];
    expect(deriveStepStatus(gateStep(), blocked, [])).toBe('blocked');
  });

  // pipeline-efficiency #10 — a round whose check failed has no review in it
  // (`verify-before-review`); while the producer revises, the gate is turning,
  // not stuck on a reviewer it never asked.
  it('a review left out behind a failed check does not read as blocked', () => {
    const gate = gateStep({
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l1', 'local_verification'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const rows = [
      record({ id: 'd', activityType: 'developer', status: 'success' }),
      record({
        id: 'lv',
        activityType: 'local_verification',
        status: 'success',
        inputData: { parameters: { cycle: 1 } },
        outputData: { shape: 'system_result', decision: 'rejected' },
      }),
    ];
    expect(deriveStepStatus(gate, rows, [])).toBe('active');
    // The same round with a passed check and no review yet is still missing it.
    const passed = [
      rows[0],
      record({
        id: 'lv',
        activityType: 'local_verification',
        status: 'success',
        inputData: { parameters: { cycle: 1 } },
        outputData: { shape: 'system_result', decision: 'approved' },
      }),
    ].filter((r) => r !== undefined);
    expect(deriveStepStatus(gate, passed, [])).toBe('blocked');
  });

  it('CR-1: a failed round the gate has since passed does not keep the step red', () => {
    // Cycle 1 failed, the gate turned again, cycle 2 approved — and the rail
    // still showed ✗ on design review and plan review while the workflow had
    // moved on to planning. Only the standing row per activity counts.
    const rows = [
      record({
        id: 'v1',
        activityType: 'design_review',
        status: 'failed',
        startedAt: '2026-01-01T00:00:00Z',
      }),
      record({
        id: 'v2',
        activityType: 'design_review',
        status: 'success',
        startedAt: '2026-01-01T02:00:00Z',
      }),
    ];
    expect(deriveStepStatus(gateStep(), rows, [])).toBe('success');
  });

  it('CR-1: a superseded blocked round does not keep the step orange either', () => {
    const rows = [
      record({
        id: 'v1',
        activityType: 'design_review',
        status: 'blocked',
        startedAt: '2026-01-01T00:00:00Z',
      }),
      record({
        id: 'v2',
        activityType: 'design_review',
        status: 'success',
        startedAt: '2026-01-01T02:00:00Z',
      }),
    ];
    expect(deriveStepStatus(gateStep(), rows, [])).toBe('success');
  });

  it('a validator whose LATEST round failed still fails the gate', () => {
    const rows = [
      record({
        id: 'v1',
        activityType: 'design_review',
        status: 'success',
        startedAt: '2026-01-01T00:00:00Z',
      }),
      record({
        id: 'v2',
        activityType: 'design_review',
        status: 'failed',
        startedAt: '2026-01-01T02:00:00Z',
      }),
    ];
    expect(deriveStepStatus(gateStep(), rows, [])).toBe('failed');
  });

  it('succeeds only on an approving validator', () => {
    expect(
      deriveStepStatus(
        gateStep(),
        [record({ id: 'v', activityType: 'design_review', status: 'success' })],
        [],
      ),
    ).toBe('success');
  });

  it('stays active while the latest validator rejected — the cycle turns again', () => {
    expect(
      deriveStepStatus(
        gateStep(),
        [
          record({
            id: 'v',
            activityType: 'design_review',
            status: 'success',
            outputData: { decision: 'rejected' },
          }),
        ],
        [],
      ),
    ).toBe('active');
  });

  it('stays pending while only the producer has run — the review has not started', () => {
    for (const status of ['in_progress', 'success', 'failed', 'blocked']) {
      expect(deriveStepStatus(gateStep(), [record({ activityType: 'design', status })], [])).toBe(
        'pending',
      );
    }
  });
});

describe('child_workflow steps', () => {
  it('is pending with no phases', () => {
    expect(deriveStepStatus(childStep(), [], [])).toBe('pending');
  });

  it('surfaces the worst phase state', () => {
    expect(
      deriveStepStatus(childStep(), [], [phase(), phase({ id: 'p2', status: 'failed' })]),
    ).toBe('failed');
    expect(
      deriveStepStatus(childStep(), [], [phase(), phase({ id: 'p2', status: 'blocked' })]),
    ).toBe('blocked');
  });

  it('succeeds only when every phase completed', () => {
    expect(deriveStepStatus(childStep(), [], [phase(), phase({ id: 'p2' })])).toBe('success');
    expect(
      deriveStepStatus(childStep(), [], [phase(), phase({ id: 'p2', status: 'in_progress' })]),
    ).toBe('active');
  });
});

// A gate's reviewers each get their own rail row. Those rows were scored
// through `deriveStepStatus` WITH THE GATE STEP, which runs the all-validators
// aggregate over a one-record list: every sibling validator counted missing, so
// the row came back `blocked` — a warning triangle beside its own headline
// reading "approved". A row that speaks for one reviewer reads that reviewer.
describe('deriveRecordState — one reviewer, not the whole gate', () => {
  it('an approving review is a pass, not a gate missing its siblings', () => {
    expect(deriveRecordState(record({ activityType: 'design_review', status: 'success' }))).toBe(
      'success',
    );
    // The bug, pinned: the same record through the gate step reads blocked.
    expect(
      deriveStepStatus(
        gateStep(),
        [record({ activityType: 'design_review_cost', status: 'success' })],
        [],
      ),
    ).not.toBe('success');
  });

  it('a review that sent the work back is not a pass', () => {
    expect(
      deriveRecordState(
        record({
          activityType: 'design_review',
          status: 'success',
          outputData: { decision: 'rejected' },
        }),
      ),
    ).toBe('invalid');
  });

  it('otherwise it is the record’s own state', () => {
    expect(deriveRecordState(record({ status: 'in_progress' }))).toBe('active');
    expect(deriveRecordState(record({ status: 'failed' }))).toBe('failed');
    expect(deriveRecordState(record({ status: 'blocked' }))).toBe('blocked');
  });
});

function lensGate() {
  return gateStep({
    config: {
      producerActivityType: 'solution_architect',
      validatorActivityTypes: ['design_review_l2', 'design_review_cost'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
    },
  });
}

function levelReview(skippedLenses?: unknown) {
  return record({
    id: 'l2',
    activityType: 'design_review_l2',
    status: 'success',
    inputData: {
      parameters: {
        cycle: 1,
        assuranceLevel: 2,
        ...(skippedLenses !== undefined && { skippedLenses }),
      },
    },
    outputData: { decision: 'approved' },
  });
}

// pipeline-efficiency #8 — the design gate runs only the concern lenses the
// change needs (`lenses-by-change`); a lens it left out has no record and is
// owed none, and every call the round made says so.
describe('gate_cycle steps — a concern lens the change did not need', () => {
  it('is neither missing nor holding the gate short of green', () => {
    const skipped = [{ activityType: 'design_review_cost', reason: 'nothing metered' }];
    expect(deriveStepStatus(lensGate(), [levelReview(skipped)], [])).toBe('success');
  });

  it('a round that did not leave it out still owes it', () => {
    expect(deriveStepStatus(lensGate(), [levelReview()], [])).toBe('blocked');
  });
});
