// The obligation ledger (design-review-convergence Phase 7) — the wire shapes of the one list a
// doer answers and every reviewer of that doer attests. Obligations are extracted from the
// target repo's `_rogo/` documents (`documents.ts`): a rule is one, a checklist one per item, a
// standard / architecture one per convention / constraint. Computed in code, never authored.

import { z } from 'zod';
import { documentEvidenceSchema } from './documents.js';

// What a dispute on an obligation leads to (Phase 7, 7.11; verified-review-cycle 4.5), strongest
// first. Every gate that reads the documents — design review, detailed-design review, plan review,
// code review, the final review — reads a level the same way:
//
//   level         the doer   every reviewer   a dispute
//   must          answers    attests          sends the work back — a determinable rule
//   judgement     answers    attests          sends the work back only through a blocking finding
//                                             whose `toHold` a later check can test
//                                             (`checkableToHold`); one without is refused
//   explain       answers    attests          a condition, or a send-back where the verdict has no
//                                             conditional form (a plan review, a code review)
//   non-blocking  answers    may attest       a note: never constrains the verdict, never on the
//                                             failed list; a blocking finding on it is refused
//   guideline     —          —                listed only
export const OBLIGATION_LEVELS = [
  'must',
  'judgement',
  'explain',
  'non-blocking',
  'guideline',
] as const;
export const obligationLevelSchema = z.enum(OBLIGATION_LEVELS);
export type ObligationLevel = z.infer<typeof obligationLevelSchema>;

/** Whether the doer answers an obligation of this level in its `documentConformance`. */
export function levelOwesAnswer(level: ObligationLevel): boolean {
  return level !== 'guideline';
}

/**
 * Whether every reviewer of the doer owes an `upstreamConformance` row for it. A `non-blocking`
 * item may be attested — a dispute of it is a note — and is never owed.
 */
export function levelOwesAttestation(level: ObligationLevel): boolean {
  return level === 'must' || level === 'judgement' || level === 'explain';
}

/** Whether a reviewer may file a row on it at all: any level but `guideline`. */
export function levelAttestable(level: ObligationLevel): boolean {
  return level !== 'guideline';
}

/**
 * Whether a dispute of it sends the work back: a `must`, and a `judgement` — the latter only
 * through a blocking finding with a checkable `toHold` (the review protocol's rule holds it to
 * that). An `explain` takes a condition instead; a `non-blocking` and a `guideline` never block.
 */
export function levelDisputeBlocks(level: ObligationLevel): boolean {
  return level === 'must' || level === 'judgement';
}

/** Whether a blocking finding may name it: a level a dispute of which can send the work back. */
export function levelBlockable(level: ObligationLevel): boolean {
  return level === 'must' || level === 'judgement' || level === 'explain';
}

// The design levels an item can be staged to (design-levels-adoption 3.4; the tags and their
// reading are `apps/api/src/governance/core/obligation-ledger/stage.ts`).
export const OBLIGATION_STAGES = ['architect', 'design', 'code'] as const;

export const obligationSchema = z.object({
  // `<documentId>#<n>` — n is the document's own item number, never a position after a reorder.
  id: z.string().min(3).max(90),
  documentId: z.string().min(1).max(80),
  n: z.number().int().min(1),
  // The item's text, the level tag stripped; continuation lines joined.
  text: z.string(),
  // The short plain line the obligation is listed by (obligation-readability 1.2): a rule's, or
  // an empty list's `#1`'s, document title; an item's `splitObligation(text).title`. Never part
  // of the digest. Absent on a record stored before it — the web splits `text` then.
  title: z.string().optional(),
  // Its document's frontmatter title — what a document answered not applicable as a whole folds
  // under (obligation-readability 2.5). Never part of the digest; absent on an older record.
  documentTitle: z.string().optional(),
  // Its document's file, repo-root-relative — the compiled document's `sourceFile`, which the
  // page opens whole (conversation-windows-and-detail-level 5.1). Never part of the digest;
  // absent on an older record.
  documentPath: z.string().optional(),
  level: obligationLevelSchema,
  // What a `holds` answer must cite — the document's `evidence`.
  evidence: documentEvidenceSchema,
  // The doer answers it in its own work (in-session-doer-validation 2.1): its document says
  // `answeredInWork: true`, the item is not tagged `[in-code]`, and the doer is a designer or a
  // planner. A `holds` cites what the submit writes — a section of the design, a step of the
  // plan — never existing code. Absent: answered as any other obligation.
  answeredInWork: z.literal(true).optional(),
  // The stage its item is tagged with (`[architect]`, `[design]`, `[code]`; B-24): saved, so its
  // digest is checked against saved values and never rebuilt without it. Absent: untagged, or a
  // record stored before it was saved.
  stage: z.enum(OBLIGATION_STAGES).optional(),
  // sha256(`${id}|${level}|${text}`), first 8 hex — a changed item is visible. A work-answered
  // obligation hashes `${id}|${level}|${text}|answeredInWork`, so marking one is visible too and
  // an obligation without the mark keeps its digest; a staged one appends `|stage:<stage>`.
  digest: z.string().length(8),
});
export type Obligation = z.infer<typeof obligationSchema>;

export const obligationLedgerSchema = z.object({
  // sha256 of the ordered `${id}:${digest}` lines joined by '\n', first 16 hex. Doer and
  // reviewer compare this: the reviewer's list is the doer's, byte for byte.
  digest: z.string().length(16),
  // Profile order, then n.
  obligations: z.array(obligationSchema),
});
export type ObligationLedger = z.infer<typeof obligationLedgerSchema>;

// A review finding's obligation (design-review-convergence 7.4): the id of the obligation on the
// producer's list it is about. A finding its contract counts as blocking (a design or plan
// review's `must_fix`, a code review's `blocking`, a final review's `blocker`) must name one the
// reviewer disputed; a defect no obligation covers is not a finding — the reviewer disputes the
// obligation it fails, or drops it (obligation-list-review 1.3) — except a code review, whose
// contract takes a defect with no obligation on its own evidence (`VerdictPolicy.defects`).
// Optional so findings stored before the ledger still parse.
export function findingObligationIdSchema() {
  return z
    .string()
    .min(3)
    .max(90)
    .optional()
    .describe(
      'The obligation this is about, `<documentId>#<n>` from the list you attest. A blocking ' +
        'finding must name an obligation you disputed in upstreamConformance, and every ' +
        'obligation you dispute on a send-back has one. A defect no obligation covers is no ' +
        'finding: dispute the obligation it fails, or drop it.',
    );
}
