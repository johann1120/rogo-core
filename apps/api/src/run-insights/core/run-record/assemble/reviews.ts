// Part `review_threads` (design-review-convergence 8.9): the CR's review threads — each gate's
// fold as the thread store kept it (finding → reply → close, merges, escalations), read from the
// reviewer record that opened it (`ReviewSource.reviewsOf`, _plans/activity-data-model.md 5.2) — and its
// review follow-ups with their decisions. Read by the run audit's thread checks. A record made
// before the part has none: the checks read that as no threads recorded, never as zero.

import { jsonPart } from '../domain/part.js';
import type { ReviewSource } from '../ports/RunSources.port.js';
import type { Assembled, CrAssembler, CrInput } from './assembler.js';

export const REVIEW_THREADS_KIND = 'review_threads';
// The part's role in the manifest.
export const REVIEW_THREADS_ROLE = 'review-threads';

export function reviewsAssembler(source: ReviewSource): CrAssembler {
  return {
    kind: REVIEW_THREADS_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const reviews = await source.reviewsOf(changeRequestId);
      return {
        parts: [{ role: REVIEW_THREADS_ROLE, part: jsonPart(REVIEW_THREADS_KIND, reviews) }],
        gaps: [],
      };
    },
  };
}
