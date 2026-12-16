// deriveStepState — the projection every card renders instead of record.status.
import { describe, expect, it } from 'vitest';

import { record } from '../../shared/lib/__fixtures__/snapshot';
import { deriveStepState, shortSha } from './stepState';

describe('deriveStepState', () => {
  it('an open ticket is a wait on a person, whatever the record says', () => {
    expect(deriveStepState(record({ status: 'success' }), true).kind).toBe('waiting');
    expect(deriveStepState(null, true).kind).toBe('waiting');
  });

  it('no record → pending; in_progress → running', () => {
    expect(deriveStepState(null, false).kind).toBe('pending');
    expect(deriveStepState(record({ status: 'in_progress' }), false).kind).toBe('running');
  });

  it('the announce record (human_task / waiting) is waiting, never "success"', () => {
    const announce = record({
      status: 'success',
      outputData: { shape: 'human_task', summary: 'Waiting on human verdict for x' },
    });
    expect(deriveStepState(announce, false)).toMatchObject({
      kind: 'waiting',
      label: 'waiting for you',
    });
    expect(deriveStepState(record({ status: 'waiting' }), false).kind).toBe('waiting');
  });

  it('a delivered sha is done, with the receipt', () => {
    const done = record({
      status: 'success',
      deliveredSha: 'abcdef1234567890',
      outputData: {
        shape: 'human_verdict',
        outcome: 'approved',
        resolvedByUserId: 'alice',
        resolvedAt: '2026-08-25T10:00:00.000Z',
      },
    });
    expect(deriveStepState(done, false)).toEqual({
      kind: 'done',
      label: 'done',
      reasons: [],
      receipt: { sha: 'abcdef1234567890', by: 'alice', at: '2026-08-25T10:00:00.000Z' },
    });
    expect(shortSha('abcdef1234567890')).toBe('abcdef1');
  });

  it('an invalid deliverable stays open and carries the validator reasons', () => {
    const invalid = record({
      status: 'success',
      outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'], sha: 'x' } },
    });
    expect(deriveStepState(invalid, false)).toMatchObject({
      kind: 'delivered-invalid',
      reasons: ['no VERDICT line'],
    });
  });

  it('CR-10: an invalid deliverable stays delivered-invalid even while its ticket is still open', () => {
    const invalid = record({
      status: 'waiting',
      outputData: {
        deliverable: { state: 'invalid', reasons: ["missing 'timeout', 'error'"], sha: 'e26a627' },
      },
    });
    expect(deriveStepState(invalid, true)).toMatchObject({
      kind: 'delivered-invalid',
      reasons: ["missing 'timeout', 'error'"],
    });
  });

  it('an end marker reads as ended with who/why', () => {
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
    expect(deriveStepState(ended, false)).toMatchObject({
      kind: 'ended',
      label: 'timed out',
      reasons: ['verdict timeout'],
      receipt: { sha: 'abc', by: 'workflow', at: 't' },
    });
  });

  it('failed is failed', () => {
    expect(deriveStepState(record({ status: 'failed' }), false).kind).toBe('failed');
  });
});
