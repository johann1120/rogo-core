// `documents-profile.json` (doc-catalog Phase 2) — the CR-wide document
// superset, resolved once at design triage and committed as a rendered
// contract artifact. Downstream activities READ this file and apply only the
// activity + path filters (paths once the files are known — `scope.ts`);
// they never re-resolve the catalog, so author and reviewer are scored
// against the same bytes even if `_rogo/` changes mid-CR.
//
// Computed in code, never model-authored. The digest is what the gates
// compare — read from this file on disk, never rendered into a prompt.

import type { CompiledDocument, DocumentIndex } from '@rogo/api-schemas';
import {
  claimEvidenceSpanSchema,
  claimKindSchema,
  claimVerdictMethodSchema,
  claimVerdictValueSchema,
  compiledDocumentSchema,
  OBLIGATION_STAGES,
  obligationLedgerSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { DocumentActivityFacts, DocumentCrFacts } from './select.js';
import {
  answersInWork,
  crAxesAdmit,
  documentReaches,
  orderDocuments,
  selectForActivity,
} from './select.js';

// A producer's BLOCKING conformance claim on one document, as the reviewer
// downstream of it sees it under its prior outputs.
export const producerClaimSchema = z.object({
  // The producer activity that made the claim.
  activityType: z.string(),
  documentId: z.string(),
});
export type ProducerClaim = z.infer<typeof producerClaimSchema>;

// The independent judge's call on one of a producer's delivered answers (in-session-doer-validation
// 5.6, 6.3): a `must` it answered `holds` that the judge called `contradicts` or `unsupported`,
// read off the producer's output (`producersOf`). A reviewer is shown it under the producer's list
// and looks hardest there; a `confirmed` on a `contradicts` must give its reason.
export const producerJudgeCallSchema = z.object({
  obligationId: z.string(),
  call: z.enum(['contradicts', 'unsupported']),
  // The judge's sentence and the quote it rests on; null when it gave none.
  sentence: z.string().nullable(),
  quote: z.string().nullable(),
  // The producer's reply to the call (its `judgeReply`), kept apart; null when it gave none.
  reply: z.string().nullable(),
  // The call never reached the producer: a follow-up bound dropped it.
  dropped: z.boolean(),
  // Every place the answer cites, when it cites more than its `locator`
  // (developer-loop-speed-and-judge-convergence 3.3): what the judge read, together. Absent: the
  // one locator.
  citations: z.array(z.string()).optional(),
});
export type ProducerJudgeCall = z.infer<typeof producerJudgeCallSchema>;

// A part a producer's revise changed outside what its failed list bounded, with the reason it gave
// and the failed entries it said the change fixes (obligation-list-review-and-scoped-revision 3.4,
// decision 2), read off the producer's output (`outOfBounds`, `producersOf`). A reviewer is shown
// it under the producer's list: the obligations citing the part (`reowes`) are owed again.
export const producerOutOfBoundsSchema = z.object({
  part: z.string(),
  entries: z.array(z.string()),
  reason: z.string(),
  reowes: z.array(z.string()),
});
export type ProducerOutOfBounds = z.infer<typeof producerOutOfBoundsSchema>;

// One claim a producer states about the existing code, with the one verifier's verdict on it
// (verified-review-cycle 3.1, 3.5), read off the producer's output (`producerClaimVerdictsOf`). A
// reviewer is shown every one under the producer's list, in every round: truth was decided there,
// and the reviewer reads it rather than re-derives it. `challengedBy`: the reviewer whose challenge
// the verdict was decided on.
export const producerClaimVerdictSchema = z.object({
  claimId: z.string(),
  kind: claimKindSchema,
  statement: z.string(),
  subject: z.object({ path: z.string(), symbol: z.string().optional() }),
  verdict: claimVerdictValueSchema,
  method: claimVerdictMethodSchema,
  evidence: z.array(claimEvidenceSpanSchema),
  reason: z.string().optional(),
  challengedBy: z.string().optional(),
});
export type ProducerClaimVerdict = z.infer<typeof producerClaimVerdictSchema>;

export const documentProfileEntrySchema = compiledDocumentSchema.extend({
  // The LIVE activity types this document reaches (selection-time fact —
  // the one compiler-added field that cannot be computed at compile time).
  matchedBy: z.array(z.string()),
  // Per-activity only: the stage of the activity this slice is for (design-levels-adoption 3.4),
  // stamped by `profileForActivity` — an item tagged with another stage is not on its list. Absent
  // from the committed CR-wide file, and for an activity with no stage: every item.
  obligationStage: z.enum(OBLIGATION_STAGES).optional(),
});
export type DocumentProfileEntry = z.infer<typeof documentProfileEntrySchema>;

export const documentProfileSchema = z.object({
  schemaVersion: z.literal(1),
  // sha256 over the entries' (id, digest) pairs — changes iff the delivered
  // set or any binding statement changes.
  profileDigest: z.string(),
  // Compile warnings at profile time, preserved so a stale catalog is
  // visible in the committed artifact.
  warnings: z.array(z.string()),
  // Per-activity only: the producers' blocking claims on documents this
  // activity was NOT delivered (review-gate-robustness 4b). It owes no
  // attestation for them, and its prompt says so. Absent from the committed
  // CR-wide file.
  claimsNotDelivered: z.array(producerClaimSchema).optional(),
  // Per-activity, and only for an activity that attests its producers
  // (`attestsUpstream`): the blocking claims it owes a row for — delivered to
  // it. Empty says so outright: a reviewer shown no producer rows attested
  // rows it found in the worktree, and was refused for each (cr:test CR-3's
  // final review looped 21 minutes on it).
  claimsOwed: z.array(producerClaimSchema).optional(),
  // Per-activity, and only for an activity that attests its producers: each producer's list as
  // it stamped it (design-review-convergence 7.2), narrowed to the obligations on documents this
  // activity was delivered (in-session-doer-validation 9.2), rendered verbatim under "Obligations
  // you attest" — the reviewer's list is the doer's, never re-derived from its own documents. Its
  // gate compares each digest with the list it judges. `notDelivered`: the documents of the
  // stamped list left out, named so they are never dropped in silence (absent: none).
  // `answeredInWork`: for a reviewer of code (`attestsCode`), the obligations on delivered
  // documents left out because the producer answered them in its own work (in-session-doer-
  // validation Phase 2), named for the same reason (absent: none).
  // `judgeCalls`: the judge's `contradicts` / `unsupported` calls on that part of the list
  // (in-session-doer-validation 6.3; absent: none, or a producer output from before 5.6). Absent
  // from the committed CR-wide file.
  ledgersOwed: z
    .array(
      z.object({
        activityType: z.string(),
        ledger: obligationLedgerSchema,
        notDelivered: z.array(z.string()).optional(),
        answeredInWork: z.array(z.string()).optional(),
        judgeCalls: z.array(producerJudgeCallSchema).optional(),
        // Its revise's parts changed outside the failed list (absent: none, or not a revise).
        outOfBounds: z.array(producerOutOfBoundsSchema).optional(),
        // Every claim it states, with the verifier's verdict (verified-review-cycle 3.5; absent:
        // it states none).
        claims: z.array(producerClaimVerdictSchema).optional(),
      }),
    )
    .optional(),
  // Per-activity: whether this activity answers its obligation list in
  // `documentConformance` rows (its contract's `answersObligations`, design-review-convergence
  // 7.3). False: the documents bind its work, but it owes no rows and its prompt does not ask
  // for any (pipeline-efficiency #12c). Absent from the committed CR-wide file; absent reads as
  // owed, the prompt before #12c.
  rowsOwed: z.boolean().optional(),
  // Per-activity: how the superset this slice came from was obtained — the
  // committed profile (`pinned`) or a fresh compile — and, for a pinned caller
  // that fell back, why. Kept on the attempt's record as `documents_delivered`
  // (_plans/cr-retro/run-analysis-service.md, 2.1). Absent from the committed
  // CR-wide file.
  resolution: z
    .object({ mode: z.enum(['pinned', 'fresh']), fallbackReason: z.string().optional() })
    .optional(),
  entries: z.array(documentProfileEntrySchema),
});
export type DocumentProfile = z.infer<typeof documentProfileSchema>;

/**
 * The CR-wide superset: every deliverable document whose CR axes admit it,
 * annotated with the live activities it reaches. Union on WHO (a document
 * reaching any activity is in), intersection on WHERE/WHAT (CR axes must
 * admit). Path filters are re-applied per activity once its files are
 * known (`documentPaths`, `scope.ts`) — the profile deliberately
 * over-includes.
 */
export function buildDocumentProfile(
  index: DocumentIndex,
  activities: readonly DocumentActivityFacts[],
  cr: DocumentCrFacts,
): DocumentProfile {
  const entries: DocumentProfileEntry[] = [];
  for (const doc of orderDocuments(index.documents)) {
    if (!crAxesAdmit(doc, cr)) continue;
    const matchedBy = activities
      .filter((activity) => documentReaches(doc, activity, cr))
      .map((activity) => activity.type);
    if (matchedBy.length === 0) continue;
    entries.push({ ...doc, matchedBy });
  }
  return {
    schemaVersion: 1,
    profileDigest: profileDigest(entries),
    warnings: index.warnings,
    entries,
  };
}

/**
 * The per-activity view of a (superset) profile: entries filtered and ordered
 * for ONE activity, keeping the superset's digest — the gates compare against
 * the CR-wide profile, not the activity slice.
 *
 * `claims` are the upstream producers' blocking claims (a reviewer's; empty
 * for anyone else). A claimed document is ordered ahead of an unclaimed one,
 * and the claims on a document this activity is not delivered are named on the
 * profile.
 */
export function profileForActivity(
  profile: DocumentProfile,
  activity: DocumentActivityFacts,
  cr: DocumentCrFacts,
  claims: readonly ProducerClaim[] = [],
  attests = false,
): DocumentProfile {
  const byId = new Map(profile.entries.map((entry) => [entry.id, entry]));
  const claimed = new Set(claims.map((claim) => claim.documentId));
  const { delivered } = selectForActivity(profile.entries, activity, cr, claimed);
  const deliveredIds = new Set(delivered.map((doc) => doc.id));
  const claimsNotDelivered = claims.filter((claim) => !deliveredIds.has(claim.documentId));
  return {
    schemaVersion: 1,
    profileDigest: profile.profileDigest,
    warnings: profile.warnings,
    ...(claimsNotDelivered.length > 0 && { claimsNotDelivered }),
    ...(attests && {
      claimsOwed: claims.filter((claim) => deliveredIds.has(claim.documentId)),
    }),
    entries: delivered.map((doc) => {
      const entry = byId.get(doc.id);
      if (entry === undefined) throw new Error(`profileForActivity: entry lost for ${doc.id}`);
      return forActivity(entry, activity);
    }),
  };
}

// A document marked `answeredInWork` is answered in the work by a designer or a planner only
// (in-session-doer-validation Q1): any other activity is delivered it without the mark, so its
// obligations — and their digests — are the document's as before the field. Each entry is stamped
// with the activity's stage, when it has one (design-levels-adoption 3.4): its list keeps the items
// untagged or tagged with that stage.
function forActivity(
  entry: DocumentProfileEntry,
  activity: DocumentActivityFacts,
): DocumentProfileEntry {
  const { answeredInWork, ...rest } = entry;
  const marked = answeredInWork === undefined || answersInWork(activity) ? entry : rest;
  return activity.obligationStage === undefined
    ? marked
    : { ...marked, obligationStage: activity.obligationStage };
}

// Digest over what BINDS: ids and per-document digests, in delivered order.
// Warnings and prose deliberately excluded — a reworded Why must not
// invalidate every conformance row.
export function profileDigest(entries: readonly Pick<CompiledDocument, 'id' | 'digest'>[]): string {
  return shortDigest(entries.map((entry) => `${entry.id}:${entry.digest}\n`).join(''), 16);
}

export function renderDocumentsProfile(profile: DocumentProfile): string {
  // Stable two-space render: the file is committed, so a re-resolve that
  // changes nothing must produce a byte-identical artifact.
  return `${JSON.stringify(profile, null, 2)}\n`;
}

export function parseDocumentsProfile(raw: string): DocumentProfile {
  return documentProfileSchema.parse(JSON.parse(raw));
}
