// Per design level (post-deploy-bench 0.2, from `designNumbersOf`): claims, obligations on its
// list, failure-matrix rows (each its last delivery); rounds of its review gate; review comments by
// kind on a revise, and how many were below the reviewer's level (`note_down`).

import { isRecord } from '@rogo/api-schemas/primitives';
import type { TimingRow } from '../../../../change-requests/core/timing/timing-report.js';
import type { BenchRecord, DesignDoer, LevelNumbers } from '../framework/domain.js';
import type { Measurer } from '../framework/ports.js';
import { lastDelivery, lengthOf, payloadOf } from '../framework/records.js';
import { gateOf } from './design-steps.js';

// A comment kind that never sends work back: below the reviewer's level.
export const BELOW_LEVEL_KIND = 'note_down';

function obligationsOf(payload: Record<string, unknown> | null): number | null {
  if (payload === null) return null;
  const rows = payload['documentConformance'];
  if (!Array.isArray(rows)) return null;
  return rows.reduce<number>(
    (sum, row) => sum + (isRecord(row) ? (lengthOf(row['items']) ?? 0) : 0),
    0,
  );
}

function failureRowsOf(payload: Record<string, unknown> | null): number | null {
  if (payload === null) return null;
  const analyses = payload['analyses'];
  return isRecord(analyses) ? lengthOf(analyses['failureMatrix']) : null;
}

// Each comment's kind, `?` for a comment that names none.
function commentKindsOf(review: Record<string, unknown> | null): string[] {
  const comments = review?.['comments'];
  if (!Array.isArray(comments)) return [];
  return comments.map((comment: unknown) =>
    isRecord(comment) && typeof comment['kind'] === 'string' ? comment['kind'] : '?',
  );
}

// A gate's review comments: on a revise, how many of each kind; and how many were below the level.
function commentsOf(
  records: readonly BenchRecord[],
  gate: string,
): { kinds: Map<string, number>; below: number } {
  const kinds = new Map<string, number>();
  let below = 0;
  for (const record of records) {
    if (!record.activityType.startsWith(gate)) continue;
    const review = payloadOf(record);
    const revise = review?.['verdict'] === 'revise';
    for (const kind of commentKindsOf(review)) {
      if (kind === BELOW_LEVEL_KIND) below += 1;
      if (revise) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
  }
  return { kinds, below };
}

function levelOf(
  doer: DesignDoer,
  records: readonly BenchRecord[],
  rows: readonly TimingRow[],
): LevelNumbers {
  const delivered = payloadOf(lastDelivery(records, doer));
  const gate = gateOf(doer);
  const reviewRows = rows.filter((row) => row.activityType.startsWith(gate) && !row.seeded);
  const { kinds, below } = commentsOf(records, gate);
  return {
    claims: delivered === null ? null : (lengthOf(delivered['claims']) ?? 0),
    obligations: obligationsOf(delivered),
    failureMatrixRows: failureRowsOf(delivered),
    rounds: new Set(reviewRows.map((row) => row.cycle)).size,
    reviseCommentKinds: Object.fromEntries(kinds),
    belowLevelComments: below,
  };
}

export const designLevelsMeasurer: Measurer<{ levels: Record<DesignDoer, LevelNumbers> }> = {
  id: 'design.levels',
  fields: ['levels'],
  measure({ timing, records }) {
    return {
      levels: {
        solution_architect: levelOf('solution_architect', records, timing.rows),
        detailed_design: levelOf('detailed_design', records, timing.rows),
      },
    };
  },
};
