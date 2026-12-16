// What a revise and a re-check stamped on a record (obligation-list-review-and-scoped-revision
// 3.2-3.4, 4.3), read off one activity record through the delivery reader (`./delivery.ts`):
//
//   - a reviewer's `attestations.carriedConfirms`: `[{ producer, obligationId, fromRecordId, round }]`
//     — the confirms it made in an earlier round of its gate run and carried, not attested again
//     (`review-and-ship.recheckScope: failed`; the api's `carriedConfirmsField`, `recheck.ts`);
//   - a doer's `carriedAnswers`: `{ from, obligations }` — the answers its revise
//     delivered exactly as its base record `from` gave them (`revise-carry.ts`);
//   - a doer's `obligations.outOfBounds`: `[{ part, entries, reason, reowes }]` — the parts its
//     revise changed outside its failed list's bound, each with the failed entries it fixes, its
//     reason and the obligations citing it, owed again (`revise-scope-rule.ts`); `[]` for a revise
//     that stayed inside;
//   - the stored payload's `fixes`: `[{ part, entries, reason }]` — the revise envelope's rows, one
//     per edited part, kept on the payload.
//
// Defensive throughout: a record from before these carries none and reads as null or `[]`; an
// entry that does not read is left out; nothing here throws.

import { z } from 'zod';

import { contractPayloadOf, doerPartsOf, verdictPartsOf } from './delivery';
import type { ActivityRecordRow } from './snapshotTypes';

type RecordLike = Pick<ActivityRecordRow, 'outputData'> | null;

function eachOf<T>(schema: z.ZodType<T>, raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    const parsed = schema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

const texts = z
  .unknown()
  .transform((value) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [],
  );

// ── A reviewer's carried confirms ─────────────────────────────────────────────

/** One confirm a reviewer carried from an earlier round of its gate run. */
export interface CarriedConfirmStamp {
  // The producer's activity type, as its attestation rows name it.
  readonly producer: string;
  readonly obligationId: string;
  // The reviewer record that made the confirm, and the cycle it ran in.
  readonly fromRecordId: string;
  readonly round: number;
}

const carriedConfirmSchema = z.object({
  producer: z.string(),
  obligationId: z.string(),
  fromRecordId: z.string(),
  round: z.number(),
});

/** The confirms a reviewer record carried; `[]` when it carried none, or was stored before. */
export function carriedConfirmsOf(record: RecordLike): CarriedConfirmStamp[] {
  return eachOf(carriedConfirmSchema, verdictPartsOf(record)?.attestations.carriedConfirms);
}

// ── A doer's carried answers ──────────────────────────────────────────────────

/** The answers a revise delivered unchanged from its base record. */
export interface CarriedAnswersStamp {
  readonly from: string;
  // Obligation ids (`<documentId>#<n>`).
  readonly obligations: readonly string[];
}

const carriedAnswersSchema = z.object({ from: z.string().min(1), obligations: texts });

/** A doer record's carried answers; null when it is no revise, or was stored before. */
export function carriedAnswersOf(record: RecordLike): CarriedAnswersStamp | null {
  const parsed = carriedAnswersSchema.safeParse(doerPartsOf(record)?.carriedAnswers ?? undefined);
  return parsed.success ? parsed.data : null;
}

// ── A revise's changed parts ──────────────────────────────────────────────────

/** One part a revise changed. */
export interface RevisedPart {
  readonly part: string;
  // The failed entry ids it fixes (`reviewer:<producer>:<obligationId>`, `<source>:<reviewer>:<n>`).
  readonly entries: readonly string[];
  readonly reason: string;
  // Set when the part lies outside what the failed list let the revise change: the obligations
  // citing it, owed again by the reviewer.
  readonly outOfBounds: { readonly reowes: readonly string[] } | null;
}

/** A revise's changed parts, and the base it revised when the record names it. */
export interface RevisedParts {
  readonly base: string | null;
  readonly parts: readonly RevisedPart[];
}

const fixesRowSchema = z.object({ part: z.string(), entries: texts, reason: z.string() });
const outOfBoundsSchema = fixesRowSchema.extend({ reowes: texts });

// The envelope's `fixes` rows, on the stored payload (`payload`, or the accepted `submitted` of a
// run never finalized): the revise envelope keeps them there — no part of the record holds them.
function fixesOf(record: RecordLike): z.infer<typeof fixesRowSchema>[] {
  return eachOf(fixesRowSchema, contractPayloadOf(record)?.['fixes']);
}

/**
 * The parts a revise changed: each `fixes` row (part, the failed entries it fixes, the reason),
 * marked out of bounds — with the obligations it re-owes — when `outOfBounds` names the same part;
 * then each out-of-bounds part no row names. Null when the record carries neither: no revise, a
 * revise that listed nothing, or a record stored before.
 */
export function revisedPartsOf(record: RecordLike): RevisedParts | null {
  const fixes = fixesOf(record);
  const outside = eachOf(outOfBoundsSchema, doerPartsOf(record)?.obligations.outOfBounds);
  if (fixes.length === 0 && outside.length === 0) return null;
  const outsideByPart = new Map(outside.map((row) => [row.part, row]));
  const listed = new Set(fixes.map((row) => row.part));
  const parts: RevisedPart[] = [
    ...fixes.map((row) => {
      const out = outsideByPart.get(row.part);
      return { ...row, outOfBounds: out === undefined ? null : { reowes: out.reowes } };
    }),
    ...outside
      .filter((row) => !listed.has(row.part))
      .map((row) => ({
        part: row.part,
        entries: row.entries,
        reason: row.reason,
        outOfBounds: { reowes: row.reowes },
      })),
  ];
  return { base: carriedAnswersOf(record)?.from ?? null, parts };
}

/**
 * A failed entry id as a reader names it: a reviewer's dispute by its obligation
 * (`reviewer:<producer>:<obligationId>` → `<obligationId>`), any other entry as it is.
 */
export function failedEntryLabel(id: string): string {
  if (!id.startsWith('reviewer:')) return id;
  const rest = id.slice('reviewer:'.length);
  const colon = rest.indexOf(':');
  return colon === -1 ? id : rest.slice(colon + 1);
}
