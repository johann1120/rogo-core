// Known facts (verified-review-cycle 10, `_docs/features/known-facts.md`): a claim refuted with a
// document as its evidence becomes a PROPOSED fact — the document's own words, with where they
// are — for a person to accept on the change request page. An accepted fact is delivered by
// functional area to the doers and the verifier of every later change request, and written into
// the target repository's `_rogo/facts/<area>.md` by the next change request that touches the
// area, through an idempotent handoff the store records.
//
// One fact is identified by its repository, its functional area and its key: the normalised
// source document and quoted text (`factKeyOf`, governance/core/known-facts/fact.ts) — the same
// words at the same document are one fact however many claims they refute.

import { z } from 'zod';

// proposed            made from a refutation; the person has not decided
// accepted            the person accepted it: delivered, and owed to the repository's file
// declined            the person declined it: never delivered, never proposed again
// retirement_flagged  accepted, but its own source no longer says it (the verifier's flag): not
//                     delivered, waiting for the person to retire or keep it
// retired             the person confirmed the flag: never delivered; removed from the file
export const KNOWN_FACT_STATUSES = [
  'proposed',
  'accepted',
  'declined',
  'retirement_flagged',
  'retired',
] as const;
export const knownFactStatusSchema = z.enum(KNOWN_FACT_STATUSES);
export type KnownFactStatus = z.infer<typeof knownFactStatusSchema>;

// The handoff to the change request that writes the repository's file (10.0):
// none       nothing is owed to the file (proposed, declined, or retired before it ever landed)
// pending    the file must change (an accepted fact not landed, a retired one still in it)
// claimed    a change request writes it on its branch (`changeRequestId`)
// persisted  that change request merged: the default branch says what the store says
export const KNOWN_FACT_HANDOFF_STATES = ['none', 'pending', 'claimed', 'persisted'] as const;
export const knownFactHandoffStateSchema = z.enum(KNOWN_FACT_HANDOFF_STATES);
export type KnownFactHandoffState = z.infer<typeof knownFactHandoffStateSchema>;

export const KNOWN_FACT_QUOTE_MAX = 600;
export const KNOWN_FACT_STATEMENT_MAX = 400;

// Where the fact's words are: the document, the line the quote starts on, the section, the words.
export const knownFactSourceSchema = z.object({
  path: z.string().min(1).max(300),
  line: z.number().int().min(1).optional(),
  section: z.string().min(1).max(200).optional(),
  quote: z.string().min(1).max(KNOWN_FACT_QUOTE_MAX),
});
export type KnownFactSource = z.infer<typeof knownFactSourceSchema>;

// The refutation it was made from: the change request, the step, the claim and what it said.
export const knownFactOriginSchema = z.object({
  changeRequestId: z.string().min(1).max(64),
  activityRecordId: z.string().min(1).max(64).optional(),
  activityType: z.string().min(1).max(64).optional(),
  claimId: z.string().min(1).max(64),
  claimStatement: z.string().max(500),
  // What the claim quoted or asserted, one line.
  claimExpected: z.string().max(500).optional(),
});
export type KnownFactOrigin = z.infer<typeof knownFactOriginSchema>;

// The verifier's retirement flag (10.3): its own source no longer says it.
export const knownFactRetirementSchema = z.object({
  flaggedAt: z.string(),
  // The change request whose run found it; null for one found outside a run.
  changeRequestId: z.string().min(1).max(64).nullable(),
  reason: z.string().max(500),
  evidence: z.object({
    path: z.string().min(1).max(300),
    line: z.number().int().min(1).optional(),
    read: z.string().max(500).optional(),
    found: z.string().max(500),
  }),
});
export type KnownFactRetirement = z.infer<typeof knownFactRetirementSchema>;

export const knownFactHandoffSchema = z.object({
  state: knownFactHandoffStateSchema,
  // The change request that holds it (claimed) or last wrote it (persisted).
  changeRequestId: z.string().min(1).max(64).nullable(),
  claimedAt: z.string().nullable(),
  // The merge it landed with, and when it was seen.
  persistedSha: z.string().max(64).nullable(),
  persistedAt: z.string().nullable(),
  // Whether the default branch's file holds it after the last persisted merge.
  inFile: z.boolean(),
  // Whether the holder's branch writes it into the file (claimed); null when no branch holds it.
  branchHolds: z.boolean().nullable(),
  // How many change requests claimed it: a retry after a cancellation counts again.
  claims: z.number().int().min(0),
});
export type KnownFactHandoff = z.infer<typeof knownFactHandoffSchema>;

export const knownFactWireSchema = z.object({
  id: z.string().min(1).max(64),
  repositoryId: z.string().min(1).max(64),
  functionalArea: z.string().min(1).max(120),
  factKey: z.string().min(1).max(120),
  statement: z.string().min(1).max(KNOWN_FACT_STATEMENT_MAX),
  source: knownFactSourceSchema,
  origin: knownFactOriginSchema,
  status: knownFactStatusSchema,
  // The person who accepted, declined, retired or kept it, and when.
  decidedBy: z.string().max(200).nullable(),
  decidedAt: z.string().nullable(),
  retirement: knownFactRetirementSchema.nullable(),
  handoff: knownFactHandoffSchema,
  // `_rogo/facts/<area>.md`: the file it is written to.
  documentPath: z.string().min(1).max(300),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KnownFactWire = z.infer<typeof knownFactWireSchema>;

export const knownFactsQuerySchema = z.object({
  changeRequestId: z.string().min(1).max(64),
});
export type KnownFactsQuery = z.infer<typeof knownFactsQuerySchema>;

export const knownFactsResponseSchema = z.object({ data: z.array(knownFactWireSchema) });
export type KnownFactsResponse = z.infer<typeof knownFactsResponseSchema>;

export const knownFactResponseSchema = z.object({ data: knownFactWireSchema });

// The person's word on a proposed fact. `statement` and `functionalArea` may be corrected as it is
// accepted: the default statement is the source's words, the default area the code map's for the
// claim's subject.
export const knownFactDecisionBodySchema = z.object({
  decision: z.enum(['accept', 'decline']),
  statement: z.string().trim().min(1).max(KNOWN_FACT_STATEMENT_MAX).optional(),
  functionalArea: z.string().trim().min(1).max(120).optional(),
});
export type KnownFactDecisionBody = z.infer<typeof knownFactDecisionBodySchema>;

// The person's word on a retirement flag.
export const knownFactRetirementBodySchema = z.object({
  decision: z.enum(['retire', 'keep']),
});
export type KnownFactRetirementBody = z.infer<typeof knownFactRetirementBodySchema>;
