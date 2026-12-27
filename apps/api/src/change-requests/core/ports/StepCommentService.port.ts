// Step comments — the audit trail a reviewer's reject leaves behind, read by
// the next producer cycle as `priorComments` and by the CR snapshot. A port
// because the activity engine (core) files an agent's reject comment and must
// not know the table (architecture-review Phase 12).

import type { StepCommentDisposition } from '@rogo/api-schemas';

export interface StepCommentInput {
  activityRecordId: string;
  changeRequestId: string;
  authorType: 'agent' | 'system';
  authorId: string | null;
  commentText: string;
  disposition?: StepCommentDisposition;
}

export interface IStepCommentService {
  // Throws on failure; the caller decides whether that is fatal.
  create(input: StepCommentInput): Promise<void>;
}

let _impl: IStepCommentService | undefined;

export function registerStepCommentService(impl: IStepCommentService): void {
  _impl = impl;
}

export function getStepCommentService(): IStepCommentService {
  if (!_impl) {
    throw new Error('IStepCommentService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetStepCommentService(): void {
  _impl = undefined;
}
