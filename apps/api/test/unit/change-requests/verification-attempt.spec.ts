import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type VerificationAttemptRecord,
  verificationAttemptState,
} from '../../../src/change-requests/core/cleanup/verification-attempt.js';
import { getLogger } from '../../../src/logger.js';
import type { WorkflowRun } from '../../../src/shared/core/ports/WorkflowEngine.port.js';

const OWNER = { repositoryId: 'repo', changeRequestId: 'cr', activityRecordId: 'attempt' };

function fixture() {
  const record: VerificationAttemptRecord = {
    repositoryId: 'repo',
    changeRequestId: 'cr',
    status: 'in_progress',
    completed: false,
  };
  const workflow: WorkflowRun = {
    runId: 'run',
    status: 'running',
    generation: null,
    restartOf: null,
  };
  const readers = {
    record: vi.fn(() => Promise.resolve<VerificationAttemptRecord | null>(record)),
    workflow: vi.fn(() => Promise.resolve<WorkflowRun | null>(workflow)),
  };
  return { record, workflow, readers };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('verification attempt inactivity evidence', () => {
  it.each([
    'success',
    'failed',
    'blocked',
    'waiting',
  ])('reclaims an ended %s attempt even if its CR continues', async (status) => {
    const t = fixture();
    Object.assign(t.record, { status, completed: true });
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('inactive');
    expect(t.readers.workflow).not.toHaveBeenCalled();
  });

  it('retains a running attempt', async () => {
    const t = fixture();
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('active');
  });

  it.each([
    'completed',
    'failed',
    'cancelled',
    'terminated',
    'timed_out',
  ] as const)('reclaims a matching attempt when Temporal proves its workflow %s', async (status) => {
    const t = fixture();
    t.workflow.status = status;
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('inactive');
  });

  it.each([
    'repositoryId',
    'changeRequestId',
  ] as const)('retains a record with mismatched %s', async (key) => {
    const t = fixture();
    Object.assign(t.record, { [key]: 'other', completed: true, status: 'success' });
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('unknown');
    expect(t.readers.workflow).not.toHaveBeenCalled();
  });

  it('retains an unknown record or workflow', async () => {
    const t = fixture();
    t.readers.record.mockResolvedValueOnce(null);
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('unknown');
    t.readers.workflow.mockResolvedValueOnce(null);
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('unknown');
    t.workflow.status = 'unknown';
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('unknown');
  });

  it('treats lookup errors as unknown', async () => {
    const t = fixture();
    t.readers.workflow.mockRejectedValueOnce(new Error('Temporal unavailable'));
    expect(await verificationAttemptState(OWNER, t.readers)).toBe('unknown');
  });

  it('bounds a hung lookup instead of hanging cleanup', async () => {
    vi.useFakeTimers();
    const t = fixture();
    t.readers.record.mockReturnValueOnce(
      new Promise(() => {
        /* Simulate a port that never settles. */
      }),
    );
    const read = verificationAttemptState(OWNER, t.readers);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await read).toBe('unknown');
  });

  // 6.6: the bound is `withTimeout`'s — 10 s, then "verification attempt lookup timed out"; a
  // lookup that fails after that is dropped, never an unhandled rejection.
  it('names the timeout on its warning, and drops the lookup’s late failure', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(() => {
      // Silenced: the spec reads the call.
    });
    const t = fixture();
    let fail: ((error: Error) => void) | undefined;
    t.readers.record.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const read = verificationAttemptState(OWNER, t.readers);
    await vi.advanceTimersByTimeAsync(9999);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toBe('unknown');
    const [fields, message] = warn.mock.calls.at(-1) ?? [];
    expect(message).toBe('cleanup.verification_attempt_unread');
    expect((fields as { err?: Error } | undefined)?.err?.message).toBe(
      'verification attempt lookup timed out',
    );
    fail?.(new Error('database gone'));
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('takes a lookup that answers inside the bound', async () => {
    vi.useFakeTimers();
    const t = fixture();
    t.readers.record.mockReturnValueOnce(
      new Promise((resolve) => {
        setTimeout(() => {
          resolve({ ...t.record, completed: true, status: 'success' });
        }, 9999);
      }),
    );
    const read = verificationAttemptState(OWNER, t.readers);
    await vi.advanceTimersByTimeAsync(9999);
    expect(await read).toBe('inactive');
  });
});
