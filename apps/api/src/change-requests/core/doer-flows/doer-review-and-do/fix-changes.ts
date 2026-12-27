import { changedFileWireSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../../domain/activity-record.js';
import { getCrEvidence } from '../../ports/CrEvidence.port.js';
import { getCrStore } from '../../ports/CrStore.port.js';
import { boundedDiffOf, filesChangedIn } from '../../scope/capture-changes.js';
import { isReviewRevision } from '../../structured-contract/review-revision.js';

const KIND = 'review_fix_changes';

const fixChangesSchema = z.strictObject({
  reviewedId: z.string().min(1),
  publishedId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  files: z.array(changedFileWireSchema),
  diff: z.string(),
  truncated: z.boolean(),
});
export type FixChanges = z.infer<typeof fixChangesSchema>;

export interface FixPair {
  readonly review: ActivityRecordRow;
  readonly reviewed: ActivityRecordRow;
  readonly published: ActivityRecordRow;
}

function turnOf(record: ActivityRecordRow, role: 'review' | 'publish') {
  const turn = record.inputData?.['flowTurn'];
  return isRecord(turn) && turn['role'] === role ? turn : null;
}

export function fixPairOf(attempts: readonly ActivityRecordRow[], reviewId: string) {
  const review = attempts.find((one) => one.id === reviewId);
  if (review === undefined || !isReviewRevision(review.outputData)) return null;
  const producer = turnOf(review, 'review')?.['producer'];
  const about = review.inputData?.['reviewed'];
  const deliveries = attempts.filter(
    (one) =>
      one.status === 'success' && one.activityType === producer && one.phaseId === review.phaseId,
  );
  const reviewed = deliveries.find((one) => isRecord(about) && one.id === about['recordId']);
  const published = deliveries.findLast(
    (one) => turnOf(one, 'publish')?.['revisionId'] === reviewId,
  );
  return reviewed === undefined || published === undefined
    ? null
    : ({ review, reviewed, published } satisfies FixPair);
}

function keyOf(pair: FixPair): string {
  return `review-fix-changes:${pair.reviewed.id}:${pair.published.id}`;
}

function treeOf(record: ActivityRecordRow): string | null {
  return record.outputData === null
    ? null
    : readDoerDelivery(record.outputData).delivered.deliveredTree;
}

async function storedOf(changeRequestId: string, pair: FixPair) {
  const read = await getCrStore().read(changeRequestId);
  if (read === null) throw new Error('Missing change request for the changes of a fix');
  const key = keyOf(pair);
  const entry = read.view.evidence?.find((one) => one.kind === KIND && one.key === key);
  return { key, entry, generation: read.generation };
}

export async function recordFixChanges(run: {
  readonly changeRequestId: string;
  readonly repositoryId: string;
  readonly reviewId: string;
}): Promise<void> {
  const { changeRequestId, repositoryId, reviewId } = run;
  const pair = fixPairOf(await getCrStore().attempts.list(changeRequestId), reviewId);
  if (pair === null) throw new Error(`No published fix of a reviewed delivery for ${reviewId}`);
  const from = treeOf(pair.reviewed);
  const to = treeOf(pair.published);
  if (from === null || to === null) return;
  const { key, entry, generation } = await storedOf(changeRequestId, pair);
  if (entry !== undefined) return;
  const git = getGitService();
  const range = { repositoryId, changeRequestId, from, to };
  const files = await filesChangedIn(git, range);
  const { diff, truncated } = await boundedDiffOf(git, range, files);
  const payload: FixChanges = {
    reviewedId: pair.reviewed.id,
    publishedId: pair.published.id,
    from,
    to,
    files,
    diff,
    truncated,
  };
  await getCrEvidence().save({ changeRequestId, generation, key, kind: KIND, payload });
}

export async function readFixChanges(
  changeRequestId: string,
  phaseId: string,
  reviewId: string,
): Promise<FixChanges | null> {
  const pair = fixPairOf(await getCrStore().attempts.list(changeRequestId), reviewId);
  if (pair?.review.phaseId !== phaseId) return null;
  const { entry } = await storedOf(changeRequestId, pair);
  return entry === undefined
    ? null
    : fixChangesSchema.parse(await getCrEvidence().load(changeRequestId, entry.id));
}
