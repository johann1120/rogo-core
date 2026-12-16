// A legacy review thread as it lives on the reviewer record that opened it
// (_plans/activity-data-model.md D6, 4.2): one element of `activity_records.review_threads`
// (jsonb array). The run-history backfill (`scripts/backfill-run-history.ts`, retired when the run
// history folded into the CR store, one-cr-store 6.1) copied each `review_threads` row there whole — every column, camelCase as Prisma names it, dates as ISO strings (what
// `JSON.stringify` of the row gives, the same shape the run record's `jsonRow` gives) — ordered
// by opened cycle, created time, thread id; `messages` keep their order. (stepId, threadId) is
// the element's identity on a change request. Nothing writes threads any more (the failed list
// replaced them); they are read only by the run record and its audit. Defined once here: the
// backfill wrote this shape, the readers parse it.

import { z } from 'zod';

const isoDate = z.string().min(1);

export const legacyReviewThreadSchema = z
  .object({
    id: z.string(),
    changeRequestId: z.string(),
    // The gate step as its step folders carry it (`default-cr-5`, `phase-1--default-phase-2`).
    stepId: z.string(),
    // T1, T2, …
    threadId: z.string(),
    obligationId: z.string().nullable(),
    anchor: z.string().nullable(),
    // { activityType, memberKey } of the reviewer who opened it.
    openedBy: z.unknown(),
    // Every reviewer who raised it.
    reviewers: z.unknown(),
    openedCycle: z.number().int(),
    // open | replied | resolved | still_open | escalated | deferred
    state: z.string(),
    disagreeRounds: z.number().int(),
    blocking: z.boolean(),
    outOfScope: z.boolean(),
    escalatedCycle: z.number().int().nullable(),
    // ThreadMessage[] — finding, replies, closes, in order.
    messages: z.unknown(),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  // A column a later table version had is kept, never dropped.
  .loose();

export type LegacyReviewThread = z.infer<typeof legacyReviewThreadSchema>;

/** The well-formed threads of one record's `review_threads` value; a malformed element is skipped. */
export function legacyReviewThreadsOf(value: unknown): LegacyReviewThread[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const parsed = legacyReviewThreadSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}
