import { getLogger } from '../../../logger.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import type { WorkflowRun } from '../../../shared/core/ports/WorkflowEngine.port.js';
import type { VerificationRunOwner } from '../ports/VerificationRunLease.port.js';

export interface VerificationAttemptRecord {
  changeRequestId: string;
  repositoryId: string;
  status: string;
  completed: boolean;
}

export interface VerificationAttemptReaders {
  record(id: string): Promise<VerificationAttemptRecord | null>;
  workflow(changeRequestId: string): Promise<WorkflowRun | null>;
}

const CLOSED = new Set(['completed', 'failed', 'cancelled', 'terminated', 'timed_out']);
const FINISHED = new Set(['success', 'failed', 'blocked', 'waiting', 'cancelled']);

// Positive ownership and inactivity evidence only. An active CR can leave an ended
// verification attempt behind; terminal-CR cleanup alone misses that case.
export async function verificationAttemptState(
  owner: VerificationRunOwner,
  readers: VerificationAttemptReaders,
): Promise<'active' | 'inactive' | 'unknown'> {
  try {
    const record = await bounded(readers.record(owner.activityRecordId));
    if (
      record?.changeRequestId !== owner.changeRequestId ||
      record.repositoryId !== owner.repositoryId
    )
      return 'unknown';
    if (record.completed && FINISHED.has(record.status)) return 'inactive';
    const workflow = await bounded(readers.workflow(owner.changeRequestId));
    if (workflow?.status === 'running') return 'active';
    return workflow !== null && CLOSED.has(workflow.status) ? 'inactive' : 'unknown';
  } catch (error) {
    getLogger().warn(
      {
        changeRequestId: owner.changeRequestId,
        activityRecordId: owner.activityRecordId,
        err: error,
      },
      'cleanup.verification_attempt_unread',
    );
    return 'unknown';
  }
}

// A lookup gets 10 s; one that fails after that is dropped.
function bounded<T>(read: Promise<T>): Promise<T> {
  return withTimeout(read, 10_000, {
    makeError: () => new Error('verification attempt lookup timed out'),
  });
}
