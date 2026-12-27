// The comments filed on attempts through the CR store (one-cr-store 6.3): `IStepCommentService`,
// the port the activity engine files a reviewer's reject through, kept as it was, over
// `doc.comments`. The CR snapshot and the run record read them from the document.
//
// The comment's attempt: `step_comments.activity_record_id → activity_records` is held here, read
// before apply — a comment on an attempt the change request does not have is refused, as the
// foreign key refused it (the caller decides whether that is fatal).

import { randomUUID } from 'node:crypto';

import type { CrViewStepComment } from '@rogo/api-schemas';

import type { ICrStore } from '../ports/CrStore.port.js';
import type { IStepCommentService, StepCommentInput } from '../ports/StepCommentService.port.js';
import { writeThroughStore } from './write.js';

// A comment of a document as its table's row was, the change request's id beside it.
export function stepCommentRowOf(crId: string, comment: CrViewStepComment) {
  return {
    id: comment.id,
    activityRecordId: comment.activityRecordId,
    changeRequestId: crId,
    authorType: comment.authorType,
    authorId: comment.authorId,
    commentText: comment.commentText,
    isResolved: comment.isResolved,
    createdAt: new Date(comment.createdAt),
  };
}

// The comments one attempt was filed, oldest first.
export function commentsOfAttempt(
  comments: readonly CrViewStepComment[] | undefined,
  activityRecordId: string,
): CrViewStepComment[] {
  return (comments ?? [])
    .filter((comment) => comment.activityRecordId === activityRecordId)
    .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export class CrStoreStepComments implements IStepCommentService {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(input: StepCommentInput): Promise<void> {
    const store = this.store();
    const attempts = await store.attempts.list(input.changeRequestId);
    if (!attempts.some((attempt) => attempt.id === input.activityRecordId)) {
      throw new Error(
        `change request ${input.changeRequestId} has no attempt ${input.activityRecordId}`,
      );
    }
    const comment = {
      id: randomUUID(),
      activityRecordId: input.activityRecordId,
      authorType: input.authorType,
      authorId: input.authorId,
      commentText: input.commentText,
      isResolved: false,
      createdAt: this.now().toISOString(),
      ...(input.disposition !== undefined && { disposition: input.disposition }),
    };
    const written = await writeThroughStore(store, input.changeRequestId, () => ({
      change: { kind: 'stepCommentFiled', comment },
      opId: `comment:${comment.id}`,
    }));
    if (written.read === null) throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
  }
}
