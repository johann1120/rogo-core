// deriveOutcome — the composed (record, ticketOpen) matrix nothing tested
// before CR-10: every existing spec tested "invalid" with ticketOpen fixed
// at false, and "an open ticket wins" with a plain/non-invalid record. This
// file is the missing combination.
import { describe, expect, it } from 'vitest';

import { record } from '../../shared/lib/__fixtures__/snapshot';
import { deriveGateVerdict, deriveOutcome, deriveRecordOutcomeDetail } from './recordOutcome';

describe('deriveRecordOutcomeDetail — no ticket knowledge', () => {
  it('no record is none', () => {
    expect(deriveRecordOutcomeDetail(null).outcome).toBe('none');
  });

  it('a delivered sha is delivered-valid', () => {
    expect(deriveRecordOutcomeDetail(record({ deliveredSha: 'abc123' })).outcome).toBe(
      'delivered-valid',
    );
  });

  it('an old pre-receipt success/completed record is delivered-valid', () => {
    expect(deriveRecordOutcomeDetail(record({ status: 'success' })).outcome).toBe(
      'delivered-valid',
    );
    expect(deriveRecordOutcomeDetail(record({ status: 'completed' })).outcome).toBe(
      'delivered-valid',
    );
  });

  it('an announce (status waiting, or human_task shape) is waiting even before any ticket exists', () => {
    expect(deriveRecordOutcomeDetail(record({ status: 'waiting' })).outcome).toBe('waiting');
    expect(
      deriveRecordOutcomeDetail(record({ status: 'success', outputData: { shape: 'human_task' } }))
        .outcome,
    ).toBe('waiting');
  });

  it('failed and blocked read from record.status', () => {
    expect(deriveRecordOutcomeDetail(record({ status: 'failed' })).outcome).toBe('failed');
    expect(deriveRecordOutcomeDetail(record({ status: 'blocked' })).outcome).toBe('blocked');
  });

  // failures-always-visible 3.1 — a kept result whose delivery failed is
  // blocked, with why; never done.
  it('a success whose delivery failed is blocked, with the delivery error as its reason', () => {
    expect(
      deriveRecordOutcomeDetail(
        record({ status: 'success', deliveryError: 'post-run: push failed' }),
      ),
    ).toMatchObject({ outcome: 'blocked', reasons: ['post-run: push failed'] });
    expect(
      deriveRecordOutcomeDetail(record({ status: 'blocked', errorMessage: 'session capped (x)' })),
    ).toMatchObject({ outcome: 'blocked', reasons: ['session capped (x)'] });
  });

  it('in_progress/running/pending fall to running', () => {
    for (const status of ['in_progress', 'running', 'pending']) {
      expect(deriveRecordOutcomeDetail(record({ status })).outcome).toBe('running');
    }
  });

  it('an unrecognized status is not confidently running — falls in with none', () => {
    expect(deriveRecordOutcomeDetail(record({ status: 'something_else' })).outcome).toBe('none');
  });

  it('an invalid deliverable wins over any status, and carries reasons', () => {
    const invalid = record({
      status: 'success',
      outputData: {
        deliverable: { state: 'invalid', reasons: ['missing timeout mode'], sha: 'x' },
      },
    });
    expect(deriveRecordOutcomeDetail(invalid)).toMatchObject({
      outcome: 'delivered-invalid',
      reasons: ['missing timeout mode'],
      sha: 'x',
    });
  });

  it('an ended marker wins over any status, and carries the marker', () => {
    const ended = record({
      status: 'success',
      outputData: {
        deliverable: {
          state: 'ended',
          sha: 'abc',
          marker: { status: 'timed-out', by: 'workflow', reason: 'verdict timeout', at: 't' },
        },
      },
    });
    expect(deriveRecordOutcomeDetail(ended)).toMatchObject({
      outcome: 'ended',
      reasons: ['verdict timeout'],
      sha: 'abc',
      marker: { status: 'timed-out', by: 'workflow', reason: 'verdict timeout', at: 't' },
    });
  });
});

describe('deriveOutcome — the composed matrix (the CR-10 fix)', () => {
  it('CR-10: a rejected delivery with its ticket still open stays delivered-invalid, not waiting', () => {
    const rejected = record({
      status: 'waiting',
      outputData: {
        deliverable: {
          state: 'invalid',
          reasons: ["failure matrix missing 'timeout', 'error'"],
          sha: 'e26a627',
        },
      },
    });
    expect(deriveOutcome(rejected, true)).toMatchObject({
      outcome: 'delivered-invalid',
      reasons: ["failure matrix missing 'timeout', 'error'"],
    });
  });

  it('an ended step with its ticket still open (orphan grace window) stays ended, not waiting', () => {
    const ended = record({
      status: 'success',
      outputData: { deliverable: { state: 'ended', marker: { status: 'abandoned' } } },
    });
    expect(deriveOutcome(ended, true).outcome).toBe('ended');
  });

  it('an open ticket promotes a plain success record to waiting, whatever the record says', () => {
    expect(deriveOutcome(record({ status: 'success' }), true).outcome).toBe('waiting');
    expect(deriveOutcome(null, true).outcome).toBe('waiting');
  });

  it('an open ticket promotes failed/blocked/running/none to waiting too', () => {
    expect(deriveOutcome(record({ status: 'failed' }), true).outcome).toBe('waiting');
    expect(deriveOutcome(record({ status: 'blocked' }), true).outcome).toBe('waiting');
    expect(deriveOutcome(record({ status: 'in_progress' }), true).outcome).toBe('waiting');
  });

  it('no open ticket leaves the record outcome alone', () => {
    expect(deriveOutcome(record({ status: 'success' }), false).outcome).toBe('delivered-valid');
    expect(deriveOutcome(null, false).outcome).toBe('none');
  });
});

describe('deriveGateVerdict — a reviewer verdict on someone else’s work, not this record’s own delivery', () => {
  it('reads outputData.decision, independent of deliverable.state', () => {
    expect(deriveGateVerdict(record({ outputData: { decision: 'rejected' } }))).toBe('rejected');
    expect(deriveGateVerdict(record({ outputData: { decision: 'approved' } }))).toBe('approved');
    expect(deriveGateVerdict(record({ outputData: null }))).toBeNull();
    expect(
      deriveGateVerdict(record({ outputData: { deliverable: { state: 'invalid' } } })),
    ).toBeNull();
  });
});
