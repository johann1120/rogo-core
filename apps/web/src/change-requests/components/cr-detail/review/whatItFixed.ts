import { contractPayloadOf } from '../../../lib/delivery';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { compareDesigns } from './designComparison';
import {
  agentLabelOf,
  correctedByReviewer,
  flowContextOf,
  levelWords,
  type RecordFinder,
  recordFinder,
  reviewedIdOf,
  reviewFlowPath,
  turnAfter,
  turnOfReview,
} from './reviewFlowModel';

function designLines(
  previous: ActivityRecordRow | null,
  revised: ActivityRecordRow,
): readonly string[] {
  const comparison = compareDesigns(contractPayloadOf(previous), contractPayloadOf(revised));
  if (comparison === null) return [];
  return [...comparison.sections, ...comparison.files, ...comparison.verification].map(
    (part) => `${part.label} ${part.change}`,
  );
}

function summaryLines(record: ActivityRecordRow): readonly string[] {
  const summary = contractPayloadOf(record)?.['summary'];
  const lines: readonly unknown[] = Array.isArray(summary) ? summary : [summary];
  return lines.filter((line): line is string => typeof line === 'string' && line.trim() !== '');
}

export function fixesOf(
  record: ActivityRecordRow | null | undefined,
  find: RecordFinder,
): readonly string[] {
  if (record == null || !correctedByReviewer(record)) return [];
  if (levelWords(record.reviewTurn).compares !== 'designs') return summaryLines(record);
  const reviewedId = reviewedIdOf(record);
  return designLines(reviewedId === null ? null : find(reviewedId), record);
}

export function whatItFixed(
  record: ActivityRecordRow | null | undefined,
  snapshot: CrSnapshot,
): readonly string[] {
  return fixesOf(record, recordFinder(snapshot));
}

export function whoReviewsNext(record: ActivityRecordRow, snapshot: CrSnapshot): string {
  const { records } = flowContextOf(snapshot, record);
  const path = reviewFlowPath(records, recordFinder(snapshot));
  const turn = path === null ? null : turnOfReview(path, record);
  const next = path === null || turn === null ? null : turnAfter(path, turn);
  return next === null
    ? 'It approved nothing. A different reviewer checks the revision next.'
    : `It approved nothing. ${agentLabelOf(snapshot, next.review)} reviews the revision in turn ${String(next.turn)}.`;
}
