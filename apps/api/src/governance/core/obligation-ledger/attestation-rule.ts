// The reviewer's half of the obligation ledger (audit-pipeline Phase 7; per obligation since
// design-review-convergence 7.4). A producer ANSWERED its list (its `documentConformance` rows,
// stamped, and the list itself, stamped as `obligationLedger` — 7.2); the reviewer who was shown
// that list verbatim now ATTESTS it: confirmed, or disputed with a reason, one row per `must`,
// `judgement` and `explain` obligation — no fewer; a `non-blocking` one may get a row, never owes
// one (verified-review-cycle 4.5), and a `guideline` gets none. Pure and synchronous; run by the submit gate for every
// contract that attests obligations (`attestsObligations`).
//
// A producer record from before the ledger carries rows and no list: it is attested as it was,
// one row per BLOCKING producer row on a document this reviewer was delivered.
//
// What a reviewer OWES of a list is the part on documents also delivered to it
// (in-session-doer-validation 9.2, `ledgerDeliveredTo`): a phase's code review attests the design's
// and the plan's answers as well as the developer's, and owes only those its own document slice —
// the phase's diff — reaches. Its prompt renders that narrowed list (`resolve.ts` narrows the
// hosts' `producerLedgers` the same way), and the list judged is compared with the list shown by
// the narrowed digest. The producer's stamped list itself is carried whole (`AttestedProducer`,
// and the `attestedLedgers` digest stamped from it). Without a profile, the whole list is owed.
// A reviewer of code (`codeExists`) also owes none of a producer's work-answered obligations
// (`Obligation.answeredInWork`, Phase 2): they are answered in the design or the plan that
// producer wrote, which its own reviewers attested — not in the code. Narrowed the same way, in
// the same place, so the list shown, the list owed and the digest compared stay one.
//
// Every finding is returned. A `confirmed` on a `cite_file` answer whose locator no longer
// resolves in the review-time worktree is refused — "dispute it or explain", never a silent pass.
// Every path here — a producer's cite, the reviewer's own locator, the files a confirm rests on —
// is read by the citation reader (`parseLocator`) and looked up by it (`lookup`, through the
// gate's sources: `lookupAtGate`), one path form throughout (D18 of
// one-citation-reader-and-shared-helpers).
//
// A claim cited on a producer's answer, or on a reviewer's row about it (verified-review-cycle 1.4),
// is that producer's: a bare `claim:k3` is read as `claim:<producer>/k3` (`claimOfProducer`) and
// looked up in the catalogue of every producer's claims the gate holds (`claims`). What a confirm
// cites — files and claims (`confirmCitations`) — is named here; what each rests on for the carry
// (a part's digest, a file's, a claim verdict's reads — verified-review-cycle 5.6) is decided by
// the re-check, which reads the producer's delivery (`review-protocol/recheck.ts`).
//
// An agent's `confirmed` carries its own evidence (in-session-doer-validation 6.1, 6.2): always a
// reason, saying what it checked — on a producer's `holds`, what the location shows; on a
// `not_applicable`, why the obligation does not apply; on a `waived`, the accepted decision — and
// on a `holds`, its own locator: where it looked. That locator is checked like a doer's, against
// the bytes the gate read at submit (`evidence-checks.ts`, with the obligation's evidence kind):
// the path exists, the line is in range, the quote is there. Echoing the producer's locator is
// allowed; what is checked is that the location holds what the obligation asks, now. The rule
// demands the two fields, not the schema, so attestations stored before still parse.
//
// The independent judge's calls reach the reviewer too (in-session-doer-validation 6.3): a
// producer's output carries the judge's latest call on each `must` it answered `holds`
// (`validation`, 5.6), and a `confirmed` on an answer the judge called `contradicts` must give its
// reason — whoever confirms it, a person included, and the denial names the judge's call, sentence
// and quote. Only `contradicts` is held to it: an `unsupported` (the cited bytes do not show the
// obligation) is shown to the reviewer and attested as any other answer. A producer output from
// before 5.6 carries no calls, and nothing changes for it.
//
// A producer's claims carry the one verifier's verdict (verified-review-cycle 3.1), and a reviewer
// reads it — it does not re-derive what exists (3.5). A reviewer that can file a claim challenge
// (its contract's `claimChallengesOf`) is held to that: a dispute of an obligation whose answer
// rests on a claim the verifier found to hold — a `claim:` locator on the producer's answer or on
// the reviewer's row — is refused unless a challenge names that claim
// (`attestation_claim_dispute_without_challenge`); the challenge sends its places to the same
// verifier, and once it answered `holds` on them, the dispute is refused again
// (`attestation_claim_challenge_answered`): its answer stands. A reviewer that cannot challenge is
// held to neither — its prompt shows it the verdicts, and that is all (Phase 7 widens it).

import type {
  Claim,
  ClaimChallenge,
  ClaimEvidenceSpan,
  ClaimVerdict,
  ClaimVerdictValue,
  DocumentEvidence,
  DoerDelivery,
  Obligation,
  ObligationLedger,
  UpstreamConformance,
} from '@rogo/api-schemas';
import {
  claimSchema,
  claimVerdictSchema,
  documentEvidenceSchema,
  furtherLocatorsOf,
  levelAttestable,
  levelOwesAttestation,
  obligationLedgerSchema,
  readDoerDelivery,
} from '@rogo/api-schemas';
import { andMore, truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import type { Listing, Locator, SourceEntry } from '../../../shared/core/domain/citation/index.js';
import {
  claimKey,
  claimOfProducer,
  isClaimLocator,
  latestVerdictOf,
  normalisedCounterEvidence,
  parseLocator,
} from '../../../shared/core/domain/citation/index.js';
import type {
  DocumentProfile,
  ProducerClaim,
  ProducerClaimVerdict,
  ProducerJudgeCall,
  ProducerOutOfBounds,
} from '../document-driven-governance/profile.js';
import { producerOutOfBoundsSchema } from '../document-driven-governance/profile.js';
import type { DocumentVerification } from './conformance-rule.js';
import type {
  DocumentScope,
  EvidenceCheck,
  EvidenceContents,
  MissingTest,
} from './evidence-checks.js';
import {
  checkEvidence,
  lookupAtGate,
  missingTestLine,
  missingTestOf,
  QUOTE_LINE_WINDOW,
  quotedLocatorOf,
} from './evidence-checks.js';
import { ledgerDigestOf, verifyLedger } from './ledger.js';

// A producer row as it reaches a reviewer through `priorOutputs`: the hoisted, stamped rows of a
// record written since audit-pipeline Phase 2, or the raw payload rows of an older record (no
// severity — then nothing is owed for it, though it may still be attested).
const producerRowSchema = z.looseObject({
  documentId: z.string().min(1),
  status: z.enum(['holds', 'not_applicable', 'waived']),
  locator: z.string().optional(),
  severity: z.string().optional(),
  evidence: z.string().optional(),
  items: z
    .array(
      z.looseObject({
        n: z.number(),
        status: z.string(),
        locator: z.string().optional(),
        // An answer's further citations (developer-loop-speed-and-judge-convergence 3.3).
        locators: z.array(z.string()).optional(),
        reason: z.string().optional(),
      }),
    )
    .optional(),
});
export type ProducerConformanceRow = z.infer<typeof producerRowSchema>;

// One answer of a producer's `validation` summary as it reaches a reviewer (in-session-doer-validation
// 5.6, `DeliveredJudgement`): read loosely, since an output is stored and read back by a later
// release — an entry that does not parse is not a call.
const deliveredJudgementSchema = z.looseObject({
  obligationId: z.string().min(1),
  locator: z.string(),
  // Its further citations (3.3); absent on an answer citing `locator` alone.
  locators: z.array(z.string()).optional(),
  result: z.string(),
  call: z.string().optional(),
  sentence: z.string().optional(),
  quote: z.string().optional(),
  reply: z.string().optional(),
});

export interface AttestedProducer {
  activityType: string;
  rows: ProducerConformanceRow[];
  // The list the producer answered, as it stamped it (7.2); null or absent for a record from
  // before the ledger — then it is attested per BLOCKING row.
  ledger?: ObligationLedger | null;
  // The independent judge's `contradicts` / `unsupported` calls on the answers its rows carry
  // (6.3), in its summary's order. Absent: none — no judge, every call `supports`, or an output
  // from before 5.6.
  judgeCalls?: ProducerJudgeCall[];
  // The parts its revise changed outside its failed list, each with its reason and the
  // obligations citing it (obligation-list-review-and-scoped-revision 3.4) — owed again: under
  // a narrowed re-check (Phase 4 `failed`) these stay owed. Absent: none, or not a revise.
  outOfBounds?: ProducerOutOfBounds[];
  // The verdict record on the claims its delivery states (verified-review-cycle 3.1), read as data
  // off its output (`claimVerdicts`): truth decided once, by the one verifier — the ledger reads
  // it, never re-derives it. Absent: it states no claims, or an output from before 3.1.
  claimVerdicts?: ClaimVerdict[];
  // The claims its delivery states (its payload's `claims`, each that parses), which those
  // verdicts are on — what a reviewer's challenge names and the verifier re-reads (3.5). Absent:
  // it states none.
  claims?: Claim[];
}

// A producer's list as a reviewer's prompt renders it, with the judge's calls on it and its
// revise's parts outside its failed list.
export interface ProducerLedger {
  activityType: string;
  ledger: ObligationLedger;
  judgeCalls?: ProducerJudgeCall[];
  outOfBounds?: ProducerOutOfBounds[];
  // Each claim it states with the verifier's verdict on it (verified-review-cycle 3.5): shown
  // under its list, in every round. Absent: it states none.
  claims?: ProducerClaimVerdict[];
}

// `codeExists`, `workFiles`: the work at submit, put on by the submit gate for a review whose
// capability declares its code exists (in-session-doer-validation 1.5) — a named test is checked
// against them as a doer's is. `documentScopes`: where a bare test name is searched, per
// delivered document (`attestationContextFor`).
export interface AttestationGateContext
  extends Pick<EvidenceContents, 'codeExists' | 'workFiles' | 'documentScopes' | 'claims'> {
  // Every producer this review was shown that answered documents, with its rows and its list.
  producers: AttestedProducer[];
  // The review-time worktree, tri-state like the conformance rule's: null =
  // no snapshot, locators are NOT re-checked (accepted, never "passed"). Read where there is no
  // `listing`.
  pathExists: ((relPath: string) => boolean) | null;
  // The worktree's typed listing taken at submit (`judgedGateContext`,
  // one-citation-reader-and-shared-helpers 3.7), in place of `pathExists`. Null: it could not be
  // taken. Absent: not taken.
  listing?: Listing | null;
  // What the gate read at submit (`judgedGateContext`'s evidence reads, in-session-doer-validation
  // 1.1, 6.2): the files this reviewer's own locators and the producers' answers it confirmed
  // cite, repo-relative path → its bytes, a directory's entries, or why it has none (a plain null:
  // the read failed or hit a cap — not checked). A path absent from the map was not read. Absent:
  // nothing was read.
  contents?: ReadonlyMap<string, SourceEntry | string | null>;
  // The documents delivered to this reviewer (review-gate-robustness 4b). A
  // claim of a producer WITHOUT a list on any other document is owed no
  // attestation: the reviewer was never shown it — nor is an obligation on any other document
  // of a producer's list (in-session-doer-validation 9.2). Null or absent = no profile.
  delivered?: ReadonlySet<string> | null;
  // The digest of each producer's list as this reviewer's prompt rendered it (its profile's
  // `ledgersOwed`, narrowed to `delivered`), by producer activity type. A list judged against a
  // different digest than the one shown is refused — it must never happen. Null or absent: no
  // profile, nothing to compare.
  shown?: Readonly<Record<string, string>> | null;
  // The confirms this reviewer carries from earlier rounds of its gate run
  // (obligation-list-review-and-scoped-revision 4.3, `review-and-ship.recheckScope: failed`): owed
  // no row again. Read by `missingRule` alone (decision 7) — the list shown, the list owed by
  // `owedAttestations`, the digest check and the verdict rule stay whole. Absent: none carried.
  carried?: readonly CarriedConfirm[];
  // What the verifier answered on this reviewer's claim challenges in this run (3.5), put on by
  // the submit gate from the run's validation record (`withClaimChallengeVerdicts`): per producer
  // claim, the places it was asked on and its verdict. Absent: none was answered yet.
  challengeVerdicts?: readonly ChallengeVerdict[];
}

// The verifier's answer on one claim challenge (3.5): the claim (its producer and id), the
// places the challenge gave, and what the verifier found on them.
export interface ChallengeVerdict {
  producer: string;
  claimId: string;
  locators: readonly string[];
  verdict: ClaimVerdictValue;
  reason?: string;
  evidence: readonly ClaimEvidenceSpan[];
}

// One confirm a reviewer carries (4.3): its own `confirmed` of `obligationId` on `producer`'s list,
// made in round `round` of this gate run on the record `fromRecordId`, on the same answer and the
// same cited files as now.
export interface CarriedConfirm {
  producer: string;
  obligationId: string;
  fromRecordId: string;
  round: number;
}

/**
 * The attestation context a review contract's gate reads: the producers under its prior outputs,
 * the documents its profile delivered, and the lists its prompt rendered.
 */
export function attestationContextFor(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
  documentProfile: DocumentProfile | null | undefined,
  pathExists: AttestationGateContext['pathExists'],
  // The review's work is code that exists (its contract's `attestsObligations.codeExists`): put
  // on here as well as at submit, so every judgement of this context — a canned payload's
  // included — narrows the lists as the prompt did.
  { codeExists = false }: { codeExists?: boolean } = {},
): AttestationGateContext {
  return {
    producers: producersOf(priorOutputs),
    pathExists,
    ...(codeExists && { codeExists: true }),
    delivered:
      documentProfile == null ? null : new Set(documentProfile.entries.map((entry) => entry.id)),
    ...(documentProfile != null && {
      documentScopes: new Map<string, DocumentScope>(
        documentProfile.entries.map((entry) => [
          entry.id,
          { paths: entry.paths, excludePaths: entry.excludePaths },
        ]),
      ),
    }),
    shown:
      documentProfile?.ledgersOwed === undefined
        ? null
        : Object.fromEntries(
            documentProfile.ledgersOwed.map((owed) => [owed.activityType, owed.ledger.digest]),
          ),
  };
}

/**
 * A producer's list as this reviewer owes it (in-session-doer-validation 9.2): the obligations on
 * documents also delivered to it, in the list's order, under the digest of what is kept — the list
 * its prompt renders and its gate judges. `delivered` null (no profile): every document. A reviewer
 * of code (`codeExists`) is left none of the obligations the producer answered in its own work
 * (`answeredInWork`, Phase 2). Nothing left out: the list as stamped.
 */
export function ledgerDeliveredTo(
  ledger: ObligationLedger,
  delivered: ReadonlySet<string> | null,
  codeExists = false,
): ObligationLedger {
  const obligations = ledger.obligations.filter(
    (obligation) =>
      (delivered === null || delivered.has(obligation.documentId)) &&
      !(codeExists && obligation.answeredInWork === true),
  );
  return obligations.length === ledger.obligations.length
    ? ledger
    : { digest: ledgerDigestOf(obligations), obligations };
}

/**
 * The judge's calls on the obligations of a list (6.3) — a producer's calls narrowed with its list
 * to what a reviewer owes (`ledgerDeliveredTo`), so it is shown no call on an obligation it was not
 * delivered.
 */
export function judgeCallsOn(
  calls: readonly ProducerJudgeCall[],
  ledger: ObligationLedger,
): ProducerJudgeCall[] {
  const ids = new Set(ledger.obligations.map((obligation) => obligation.id));
  return calls.filter((call) => ids.has(call.obligationId));
}

/**
 * The BLOCKING claims of producers without a list, flattened — what a reviewer's document
 * selection ranks ahead of the rest (review-gate-robustness 4a). A producer that stamped its list
 * is attested from the list itself, narrowed to what this reviewer is delivered
 * (`ledgerDeliveredTo`).
 */
export function blockingClaimsOf(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): ProducerClaim[] {
  return producersOf(priorOutputs)
    .filter((producer) => producer.ledger == null)
    .flatMap((producer) =>
      producer.rows
        .filter((row) => row.severity === 'blocking')
        .map((row) => ({ activityType: producer.activityType, documentId: row.documentId })),
    );
}

/**
 * The producers' lists this reviewer attests, in prior-output order — what its prompt renders
 * verbatim under "Obligations you attest" — each with the judge's calls on its answers (6.3).
 */
export function producerLedgersOf(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): ProducerLedger[] {
  return producersOf(priorOutputs).flatMap((producer) =>
    producer.ledger == null
      ? []
      : [
          {
            activityType: producer.activityType,
            ledger: producer.ledger,
            ...(producer.judgeCalls !== undefined && { judgeCalls: producer.judgeCalls }),
            ...(producer.outOfBounds !== undefined && { outOfBounds: producer.outOfBounds }),
            ...withClaimVerdicts(producer),
          },
        ],
  );
}

// A producer's claims, each with its standing verdict (3.5) — `{}` when it states none.
function withClaimVerdicts(producer: AttestedProducer): { claims?: ProducerClaimVerdict[] } {
  const claims = producerClaimVerdictsOf(producer);
  return claims.length === 0 ? {} : { claims };
}

/**
 * Each claim a producer states, in its order, with the verdict its delivery carries on it — what a
 * reviewer is shown under the producer's list (verified-review-cycle 3.5). A claim the record holds
 * no verdict for is shown `undeterminable`, `not_verified`, as the delivery would carry it.
 */
export function producerClaimVerdictsOf(producer: AttestedProducer): ProducerClaimVerdict[] {
  const verdicts = producer.claimVerdicts ?? [];
  return (producer.claims ?? []).map((claim): ProducerClaimVerdict => {
    const verdict = latestVerdictOf(verdicts, claim.id);
    return {
      claimId: claim.id,
      kind: claim.kind,
      statement: claim.statement,
      subject: {
        path: claim.subject.path,
        ...(claim.subject.symbol !== undefined && { symbol: claim.subject.symbol }),
      },
      verdict: verdict?.verdict ?? 'undeterminable',
      method: verdict?.method ?? 'reading',
      evidence: verdict?.evidence ?? [],
      ...(verdict === undefined
        ? { reason: 'not_verified' }
        : verdict.reason !== undefined && { reason: verdict.reason }),
      ...(verdict?.challenge !== undefined && { challengedBy: verdict.challenge.by }),
    };
  });
}

/**
 * The blocking claims (of producers without a list) this reviewer owes nothing for, because their
 * document was not delivered to it. Hoisted with the verdict and carried by `gate.decided`: not
 * attested, and never silently passed either.
 */
export function claimsNotOwed(ctx: AttestationGateContext): ProducerClaim[] {
  const delivered = ctx.delivered;
  if (delivered == null) return [];
  return ctx.producers
    .filter((producer) => producer.ledger == null)
    .flatMap((producer) =>
      producer.rows
        .filter((row) => row.severity === 'blocking' && !delivered.has(row.documentId))
        .map((row) => ({ activityType: producer.activityType, documentId: row.documentId })),
    );
}

/**
 * The producers a review may attest, read off its prior outputs: every output carrying a stamped
 * `obligationLedger` or a `documentConformance` array (hoisted and stamped since Phase 2, else
 * the raw payload rows). Producers with neither are not listed — nothing to attest, nothing owed.
 */
export function producersOf(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): AttestedProducer[] {
  const producers: AttestedProducer[] = [];
  for (const [activityType, output] of Object.entries(priorOutputs)) {
    // Through the delivery reader: the doer's parts, either layout.
    const delivery = readDoerDelivery(output);
    const rows = producerRowsOf(delivery);
    // As the schema reads it (the reader keeps the stored value).
    const stamped = obligationLedgerSchema.safeParse(delivery.obligations.ledger);
    const ledger = stamped.success ? stamped.data : null;
    if (ledger === null && rows.length === 0) continue;
    const judgeCalls = ledger === null ? [] : judgeCallsOf(delivery.run.validation, ledger, rows);
    const outOfBounds = outOfBoundsOf(delivery.obligations.outOfBounds);
    const claimVerdicts = claimVerdictsOf(delivery.claims);
    const claims = claimsOf(delivery.read.payloads.stored);
    producers.push({
      activityType,
      rows,
      ledger,
      ...(judgeCalls.length > 0 && { judgeCalls }),
      ...(outOfBounds.length > 0 && { outOfBounds }),
      ...(claimVerdicts.length > 0 && { claimVerdicts }),
      ...(claims.length > 0 && { claims }),
    });
  }
  return producers;
}

// A producer output's conformance rows: hoisted and stamped on the output, else the payload's raw
// ones (the reader's `documentConformance` part); each that parses, in order.
function producerRowsOf(delivery: DoerDelivery): ProducerConformanceRow[] {
  const raw: readonly unknown[] = delivery.documentConformance;
  return raw.flatMap((row) => {
    const parsed = producerRowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

// A delivery's claim verdicts (verified-review-cycle 3.1), its `claims` part (`claimVerdicts` in
// the legacy layout): the entries that parse with the wire
// schema, in order; `[]` when there are none. Read loosely, entry by entry: a stored output is read
// back by a later release, and one entry it cannot read does not cost the others.
function claimVerdictsOf(raw: unknown): ClaimVerdict[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const parsed = claimVerdictSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// The claims a stored payload states (verified-review-cycle 1.1: `claims`, spread only by an
// adopter), each that parses with the wire schema, in order; `[]` for a payload with none. Read
// loosely, entry by entry, as the verdicts are.
function claimsOf(payload: unknown): Claim[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const raw = (payload as Record<string, unknown>)['claims'];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const parsed = claimSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// A revise's `outOfBounds` stamp (obligation-list-review-and-scoped-revision 3.4): the rows that
// parse, in order; `[]` when there is none.
function outOfBoundsOf(raw: unknown): ProducerOutOfBounds[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    const parsed = producerOutOfBoundsSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * The obligations a producer's revise re-owes (obligation-list-review-and-scoped-revision 3.4):
 * those citing a part it changed outside its failed list. What a narrowed re-check (Phase 4)
 * keeps owed whatever it carried.
 */
export function reowedObligationIds(producer: Pick<AttestedProducer, 'outOfBounds'>): string[] {
  return [...new Set((producer.outOfBounds ?? []).flatMap((part) => part.reowes))];
}

/**
 * The judge's `contradicts` / `unsupported` calls in a producer's `validation` summary (5.6) —
 * also a call a follow-up bound kept from the producer (`dropped`, its call kept). A call is kept
 * only when it is on the answer the producer's rows carry: a `must` on its list it answered
 * `holds` at the same locator (and the same further `locators`). A `supports`, a `not_checked`,
 * an entry that does not parse, or a summary that is not there — nothing; never thrown.
 */
function judgeCallsOf(
  raw: unknown,
  ledger: ObligationLedger,
  rows: readonly ProducerConformanceRow[],
): ProducerJudgeCall[] {
  const answers = judgeAnswersOf(raw);
  const obligations = new Map(ledger.obligations.map((obligation) => [obligation.id, obligation]));
  return answers.flatMap((entry): ProducerJudgeCall[] => {
    const parsed = deliveredJudgementSchema.safeParse(entry);
    if (!parsed.success) return [];
    const judged = parsed.data;
    const call = problemCallOf(judged.result, judged.call);
    const obligation = obligations.get(judged.obligationId);
    if (call === null || obligation?.level !== 'must') return [];
    const answer = listedAnswerOf(
      rows.find((row) => row.documentId === obligation.documentId),
      obligation,
    );
    if (answer.status !== 'holds' || answer.locator?.trim() !== judged.locator.trim()) return [];
    if ((answer.locators ?? []).join('\n') !== (judged.locators ?? []).join('\n')) return [];
    return [
      {
        obligationId: obligation.id,
        call,
        sentence: nonEmpty(judged.sentence) ? judged.sentence : null,
        quote: nonEmpty(judged.quote) ? judged.quote : null,
        reply: nonEmpty(judged.reply) ? judged.reply : null,
        dropped: judged.result === 'dropped',
        ...(answer.locators !== undefined && {
          citations: [judged.locator.trim(), ...answer.locators],
        }),
      },
    ];
  });
}

// `validation.judge.answers`, or `[]` when the summary is not there or not that shape.
function judgeAnswersOf(raw: unknown): unknown[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const judge = (raw as Record<string, unknown>)['judge'];
  if (typeof judge !== 'object' || judge === null) return [];
  const answers = (judge as Record<string, unknown>)['answers'];
  return Array.isArray(answers) ? answers : [];
}

// The judge's call a reviewer is shown: the result itself, or the call a `dropped` round kept.
function problemCallOf(result: string, call: string | undefined): ProducerJudgeCall['call'] | null {
  const called = result === 'dropped' ? call : result;
  return called === 'contradicts' || called === 'unsupported' ? called : null;
}

export interface RowRef {
  activityType: string;
  documentId: string;
  obligationId?: string;
}

export type AttestationFinding =
  | { rule: 'attestation_ledger_mismatch'; producers: string[] }
  | { rule: 'attestation_per_obligation'; rows: RowRef[] }
  // `known`: what a row may name instead, `<activityType>:<obligationId or documentId>`
  // (model-step-tools 2.6).
  | { rule: 'attestation_unknown'; rows: RowRef[]; known: string[] }
  | { rule: 'attestation_not_owed'; rows: RowRef[] }
  | { rule: 'attestation_duplicate'; rows: RowRef[] }
  | { rule: 'attestation_missing'; rows: RowRef[]; owed: OwedAttestation[] }
  | { rule: 'attestation_reason_missing'; rows: RowRef[] }
  // An agent's confirm with no reason (in-session-doer-validation 6.1); `answered` is what the
  // producer answered, so the denial says what the reason addresses.
  | {
      rule: 'attestation_confirm_reason_missing';
      rows: (RowRef & { answered: ProducerAnswerStatus | null })[];
    }
  // A confirm, by an agent or a person, of an answer the independent judge called `contradicts`,
  // with no reason (6.3); each row carries the judge's sentence and quote, so the denial says why.
  | {
      rule: 'attestation_contradicted_confirm_reason_missing';
      rows: (RowRef & Pick<ProducerJudgeCall, 'sentence' | 'quote' | 'dropped'>)[];
    }
  // An agent's confirm of a producer's `holds` with no locator of its own (6.1).
  | {
      rule: 'attestation_confirm_locator_missing';
      rows: (RowRef & { evidence: DocumentEvidence | null })[];
    }
  | { rule: 'attestation_stale_locator'; rows: (RowRef & { locator: string })[] }
  // The reviewer's own locator, checked like a doer's (6.2): its path is not in the worktree …
  | { rule: 'attestation_locator_unresolved'; rows: (RowRef & { locator: string })[] }
  // … its line is past the end of the file …
  | {
      rule: 'attestation_locator_line_out_of_range';
      rows: (RowRef & { locator: string; line: number; lineCount: number })[];
    }
  // … it is not `path:line — quoted text` on a `quote_line` obligation …
  | { rule: 'attestation_locator_quote_malformed'; rows: (RowRef & { locator: string })[] }
  // … or its quote is not within QUOTE_LINE_WINDOW lines of its line; `actual` is that line now.
  | {
      rule: 'attestation_locator_quote_mismatch';
      rows: (RowRef & { locator: string; line: number; actual: string })[];
    }
  // … or, where the work's code exists, the test it names is not there (1.5).
  | {
      rule: 'attestation_locator_test_missing';
      rows: (RowRef & { locator: string } & MissingTest)[];
    }
  | { rule: 'attestation_disputed_on_approve'; rows: RowRef[] }
  // A challenge naming a claim no producer this reviewer attests states (3.5).
  // `known`: the claims a challenge may name, `<activityType>/<claimId>` (model-step-tools 2.6).
  | { rule: 'attestation_claim_challenge_unknown'; challenges: ClaimRefOf[]; known: string[] }
  // A dispute resting on a claim the verifier found to hold, with no challenge naming it (3.5).
  | { rule: 'attestation_claim_dispute_without_challenge'; rows: (RowRef & RestingClaim)[] }
  // A dispute resting on a claim whose challenge the verifier answered `holds` (3.5).
  | {
      rule: 'attestation_claim_challenge_answered';
      rows: (RowRef & RestingClaim & { answer: string | null })[];
    };

// A claim by its producer and id.
export interface ClaimRefOf {
  activityType: string;
  claimId: string;
}

// The claim a disputed row rests on, as a denial names it: its producer and id, its statement
// when the producer's record holds it, and the places its `holds` rests on.
export interface RestingClaim {
  claim: ClaimRefOf;
  statement: string | null;
  evidence: readonly ClaimEvidenceSpan[];
}

// What a producer answered to the obligation (or, without a list, the document) a row attests.
export type ProducerAnswerStatus = 'holds' | 'not_applicable' | 'not_followed' | 'waived';

export interface ProducerAnswer {
  // Null when the producer's record holds no answer to it.
  status: ProducerAnswerStatus | null;
  // The locator a `holds` answer cites; null for any other answer, or a `holds` that cites none.
  locator: string | null;
  // A `holds` item's further citations (3.3), when it gives any — part of what a carried confirm
  // rests on (`recheck.ts`). Absent: none.
  locators?: string[];
  // The evidence kind a `holds` cites by — the obligation's, or a list-less row's stamped kind;
  // null when the row carries none (a record from before Phase 2).
  evidence: DocumentEvidence | null;
  // A `must` obligation, or a list-less producer's BLOCKING row — read first at submit.
  must: boolean;
}

// An obligation still owed an attestation, with what the denial re-emits.
export interface OwedAttestation {
  activityType: string;
  id: string;
  documentId: string;
  level: Obligation['level'];
  text: string;
}

// An attested obligation, resolved against its producer's list.
export interface AttestedObligation {
  activityType: string;
  obligation: Obligation;
  row: UpstreamConformance;
}

/**
 * The obligations this reviewer disputed, resolved against the lists — what the verdict rule
 * (7.5) and the blocking-finding rule (7.6) read.
 */
export function attestedObligations(
  rows: readonly UpstreamConformance[],
  ctx: AttestationGateContext,
): AttestedObligation[] {
  const lists = ledgerProducers(ctx);
  return rows.flatMap((row) => {
    if (row.obligationId === undefined) return [];
    const obligation = lists.get(row.activityType)?.byId.get(row.obligationId);
    return obligation === undefined ? [] : [{ activityType: row.activityType, obligation, row }];
  });
}

/**
 * The `must`, `judgement` and `explain` obligations on every producer's list, on the documents
 * delivered to this reviewer (`ledgerDeliveredTo`, 9.2) — a `non-blocking` one is never owed.
 *
 * An obligation the producer answers by its own work (plan Phase 2: `Obligation.answeredInWork`,
 * from a document's `answeredInWork: true`, plan Q1) is owed by the reviewers of that work — a
 * design's, a plan's — not by a review of code (`codeExists`) re-attesting the producer's claims
 * against a diff: `ledgerDeliveredTo` leaves it out there.
 */
export function owedAttestations(ctx: AttestationGateContext): OwedAttestation[] {
  const delivered = ctx.delivered ?? null;
  const codeExists = ctx.codeExists === true;
  return ctx.producers.flatMap((producer) =>
    (producer.ledger == null
      ? []
      : ledgerDeliveredTo(producer.ledger, delivered, codeExists).obligations
    )
      .filter((obligation) => levelOwesAttestation(obligation.level))
      .map((obligation) => ({
        activityType: producer.activityType,
        id: obligation.id,
        documentId: obligation.documentId,
        level: obligation.level,
        text: obligation.text,
      })),
  );
}

/**
 * What this reviewer owes a row for now (obligation-list-review-and-scoped-revision 4.3):
 * `owedAttestations` less the confirms it carries (`ctx.carried`). The whole list without any —
 * under `all`, for a person, on a first round. Read by `missingRule` and a canned reviewer only.
 */
export function owedNow(ctx: AttestationGateContext): OwedAttestation[] {
  const carried = carriedKeys(ctx);
  const owed = owedAttestations(ctx);
  return carried.size === 0
    ? owed
    : owed.filter((item) => !carried.has(key(item.activityType, item.id)));
}

// `producer/obligationId` of every confirm carried.
function carriedKeys(ctx: AttestationGateContext): Set<string> {
  return new Set((ctx.carried ?? []).map((entry) => key(entry.producer, entry.obligationId)));
}

/**
 * What a confirm cites (4.3; verified-review-cycle 5.6): each place its own locator and the
 * producer's `holds` answer name, by the obligation's evidence kind, each once — a repo file
 * (`path`, normalised), or a claim (`claim:k3`, the row's producer's when bare). What each rests on
 * is the carry's to decide (`review-protocol/recheck.ts`): a file by its content digest, unless it
 * is the producer's own document — then by the digest of the part the locator names there; a
 * claim by its part's digest and the files its verdict read. `[]` when it cites none (an answer
 * other than `holds`, a kind that cites nothing). Null when a place cannot be named: a bare test
 * name, searched for in its document's scope — such a confirm is never carried.
 */
export function confirmCitations(
  row: UpstreamConformance,
  answer: ProducerAnswer,
): ConfirmCitation[] | null {
  if (row.assessment !== 'confirmed' || answer.status !== 'holds') return [];
  if (answer.evidence === 'none') return [];
  const cited = new Map<string, ConfirmCitation>();
  for (const locator of [row.locator ?? null, answer.locator]) {
    if (locator === null || locator.trim() === '') continue;
    const citation = citationOf(answer.evidence, locator, row.activityType);
    if (citation === null) return null;
    const at = citationKey(citation);
    if (!cited.has(at)) cited.set(at, citation);
  }
  return [...cited.values()];
}

// One place a confirm cites: a repo file (`locator` as cited, `path` the file it names), or a
// producer's claim.
export type ConfirmCitation =
  | { kind: 'file'; locator: string; path: string }
  | { kind: 'claim'; producer: string; claimId: string };

function citationKey(citation: ConfirmCitation): string {
  return citation.kind === 'file'
    ? `file\u0000${citation.locator}`
    : `claim\u0000${citation.producer}\u0000${citation.claimId}`;
}

// The place one locator of an evidence kind names (`parseLocator`); null when it names none that
// could be read — a bare test name, a quote that does not parse, a path outside the repo or the
// root, a claim with no id. A record with no kind reads as a citation. A claim (`claim:k3`):
// `producer`'s when bare.
function citationOf(
  evidence: DocumentEvidence | null,
  locator: string,
  producer: string,
): ConfirmCitation | null {
  const cited = evidence === null ? parseLocator(locator) : locatorOf(evidence, locator);
  if (cited !== null && isClaimLocator(cited)) {
    const named = claimOfProducer(cited, producer);
    if (!isClaimLocator(named) || named.claim.producer === undefined) return null;
    return named.claim.id === ''
      ? null
      : { kind: 'claim', producer: named.claim.producer, claimId: named.claim.id.toLowerCase() };
  }
  if (cited?.path == null || cited.path === '') return null;
  if (evidence === 'name_test' && cited.bare === true) return null;
  return { kind: 'file', locator: locator.trim(), path: cited.path };
}

/**
 * The corrective-deny reason, or null to allow. `approves` is whether the verdict lets the work
 * proceed, told by the contract's verdict policy so this rule never learns a verdict vocabulary;
 * it is read only for producers without a list.
 */
export function attestationReason(
  rows: readonly UpstreamConformance[],
  ctx: AttestationGateContext,
  approves: boolean,
): string | null {
  const findings = attestationFindings(rows, ctx, approves);
  const [only] = findings;
  if (only === undefined) return null;
  if (findings.length === 1) return renderAttestationFinding(only);
  return findings
    .map((finding, index) => `${String(index + 1)}. ${renderAttestationFinding(finding)}`)
    .join('\n');
}

/** Every finding on the rows, in rule order; `[]` to allow. */
export function attestationFindings(
  rows: readonly UpstreamConformance[],
  ctx: AttestationGateContext,
  approves: boolean,
  // Whether every owed obligation must be attested. False for a PERSON's verdict
  // (design-review-convergence 7.5): a one-click approval attests nothing, and what a person
  // does attest is still checked.
  owesAll = true,
  // The reviewer's claim challenges (verified-review-cycle 3.5): `[]` for one that can challenge
  // and filed none. Null (absent): this reviewer cannot challenge — the claim rules are not its.
  challenges: readonly ClaimChallenge[] | null = null,
): AttestationFinding[] {
  const answers = attestedAnswers(rows, ctx);
  const input: RuleInput = {
    rows,
    ctx,
    approves,
    owesAll,
    // A person is held to what it writes as before: whether a person's `confirmed` must carry a
    // reason and a locator too is plan Q9, undecided — this is where its answer goes.
    evidenced: owesAll,
    lists: ledgerProducers(ctx),
    filed: legacyClaims(ctx),
    answers,
    locatorChecks: reviewerLocatorChecks(answers, ctx),
    judgeCalls: judgeCallsByObligation(ctx),
    challenges,
  };
  return RULES.map((rule) => rule(input)).filter(
    (finding): finding is AttestationFinding => finding !== null,
  );
}

interface ProducerList {
  ledger: ObligationLedger;
  // The list as this reviewer owes it and its prompt rendered it: narrowed to its documents (9.2),
  // and for a reviewer of code to what the producer did not answer in its own work.
  owed: ObligationLedger;
  byId: Map<string, Obligation>;
  rows: Map<string, ProducerConformanceRow>;
}

interface FiledClaim {
  activityType: string;
  row: ProducerConformanceRow;
}

interface RuleInput {
  rows: readonly UpstreamConformance[];
  ctx: AttestationGateContext;
  approves: boolean;
  owesAll: boolean;
  // Whether a `confirmed` must carry its own evidence — a reason, and a locator on a `holds`.
  evidenced: boolean;
  // Producers with a list, by activity type.
  lists: Map<string, ProducerList>;
  // Rows of producers WITHOUT a list, by `activityType/documentId`.
  filed: Map<string, FiledClaim>;
  // Each row that names something a producer answered, with that answer.
  answers: AttestedAnswer[];
  // The check of each confirmed `holds` row's own locator.
  locatorChecks: LocatorCheck[];
  // The judge's calls on the producers' answers, by `activityType/obligationId` (6.3).
  judgeCalls: Map<string, ProducerJudgeCall>;
  // The reviewer's claim challenges; null: it cannot challenge (3.5).
  challenges: readonly ClaimChallenge[] | null;
}

// A row, and the producer answer it attests.
interface AttestedAnswer {
  row: UpstreamConformance;
  answer: ProducerAnswer;
}

// What the check of a reviewer's own locator found: its path is not in the worktree, or the
// content check's outcome (`evidence-checks.ts`).
type LocatorOutcome = { outcome: 'unresolved' } | EvidenceCheck;

interface LocatorCheck {
  row: UpstreamConformance;
  locator: string;
  evidence: DocumentEvidence | null;
  // Whether the cited path was looked up and found — in the reads, or in a real snapshot.
  found: boolean;
  check: LocatorOutcome;
}

type Rule = (input: RuleInput) => AttestationFinding | null;

function ledgerProducers(ctx: AttestationGateContext): Map<string, ProducerList> {
  const lists = new Map<string, ProducerList>();
  for (const producer of ctx.producers) {
    if (producer.ledger == null) continue;
    lists.set(producer.activityType, {
      ledger: producer.ledger,
      owed: ledgerDeliveredTo(producer.ledger, ctx.delivered ?? null, ctx.codeExists === true),
      byId: new Map(producer.ledger.obligations.map((o) => [o.id, o])),
      rows: new Map(producer.rows.map((row) => [row.documentId, row])),
    });
  }
  return lists;
}

function judgeCallsByObligation(ctx: AttestationGateContext): Map<string, ProducerJudgeCall> {
  const calls = new Map<string, ProducerJudgeCall>();
  for (const producer of ctx.producers) {
    for (const call of producer.judgeCalls ?? []) {
      calls.set(key(producer.activityType, call.obligationId), call);
    }
  }
  return calls;
}

function legacyClaims(ctx: AttestationGateContext): Map<string, FiledClaim> {
  const filed = new Map<string, FiledClaim>();
  for (const producer of ctx.producers) {
    if (producer.ledger != null) continue;
    for (const row of producer.rows) {
      filed.set(key(producer.activityType, row.documentId), {
        activityType: producer.activityType,
        row,
      });
    }
  }
  return filed;
}

// The rows against a producer without a list.
function legacyRows(input: RuleInput): UpstreamConformance[] {
  return input.rows.filter((row) => !input.lists.has(row.activityType));
}

// The rows against a producer with a list that name an obligation on it.
function listedRows(input: RuleInput): { row: UpstreamConformance; obligation: Obligation }[] {
  return input.rows.flatMap((row) => {
    if (row.obligationId === undefined) return [];
    const obligation = input.lists.get(row.activityType)?.byId.get(row.obligationId);
    return obligation?.documentId === row.documentId ? [{ row, obligation }] : [];
  });
}

// The list judged is the list shown: the stamped list's digest is true to its items, and the
// digest of the part this reviewer owes (narrowed to its documents, 9.2, and for a reviewer of code
// past the work-answered obligations) is the one the prompt rendered. A mismatch must never happen — the audit alerts on it.
const ledgerMismatchRule: Rule = ({ lists, ctx }) => {
  const shown = ctx.shown == null ? null : new Map(Object.entries(ctx.shown));
  const bad = [...lists.entries()]
    .filter(
      ([activityType, list]) =>
        // Saved against saved (`verifyLedger`, B-24): the stamped list true to its own digest, and
        // the owed part true to its digest and to the one shown.
        !verifyLedger(list.ledger, list.ledger.digest).ok ||
        (shown !== null && !verifyLedger(list.owed, shown.get(activityType) ?? null).ok),
    )
    .map(([activityType]) => activityType);
  return bad.length > 0 ? { rule: 'attestation_ledger_mismatch', producers: bad } : null;
};

// A producer with a list is attested per obligation, never per document.
const perObligationRule: Rule = (input) => {
  const bad = input.rows.filter(
    (row) => input.lists.has(row.activityType) && row.obligationId === undefined,
  );
  return bad.length > 0 ? { rule: 'attestation_per_obligation', rows: refs(bad) } : null;
};

// Rows must attest something a producer filed — an obligation on its list, or (without a list) a
// row it filed. Anything else is a typo or an answer to a different record.
const unknownRule: Rule = (input) => {
  const unknown = input.rows.filter((row) => {
    const list = input.lists.get(row.activityType);
    if (list !== undefined) {
      if (row.obligationId === undefined) return false; // perObligationRule's
      const obligation = list.byId.get(row.obligationId);
      return obligation?.documentId !== row.documentId;
    }
    return !input.filed.has(key(row.activityType, row.documentId));
  });
  if (unknown.length === 0) return null;
  const known = [
    ...[...input.lists].flatMap(([activityType, list]) =>
      [...list.byId.keys()].map((id) => `${activityType}:${id}`),
    ),
    ...[...input.filed.values()].map((claim) => `${claim.activityType}:${claim.row.documentId}`),
  ];
  return { rule: 'attestation_unknown', rows: refs(unknown), known };
};

// No more: a guideline is listed, never owed — never attested, never disputed. A `non-blocking`
// item is owed no row either, but may get one: a dispute of it is a note (4.5).
const notOwedRule: Rule = (input) => {
  const extra = listedRows(input)
    .filter(({ obligation }) => !levelAttestable(obligation.level))
    .map(({ row }) => row);
  return extra.length > 0 ? { rule: 'attestation_not_owed', rows: refs(extra) } : null;
};

const duplicateRule: Rule = (input) => {
  const seen = new Set<string>();
  const twice: UpstreamConformance[] = [];
  for (const row of input.rows) {
    const rowKey = key(row.activityType, row.obligationId ?? row.documentId);
    if (seen.has(rowKey)) twice.push(row);
    seen.add(rowKey);
  }
  return twice.length > 0 ? { rule: 'attestation_duplicate', rows: refs(twice) } : null;
};

// No fewer: every must and explain obligation on every list that is on a document this reviewer
// was delivered (9.2), and — for a producer without a list — every blocking row on a document this
// reviewer was shown (`claimsNotOwed`: prod CR-1's
// plan reviewer was refused 2–4 times per review for rows about documents it never received).
const missingRule: Rule = (input) => {
  if (!input.owesAll) return null;
  const attested = new Set(
    input.rows.map((row) => key(row.activityType, row.obligationId ?? row.documentId)),
  );
  // Under a narrowed re-check, the confirms carried are owed no row again (4.3) — this rule alone.
  const owed = owedNow(input.ctx).filter((item) => !attested.has(key(item.activityType, item.id)));
  const delivered = input.ctx.delivered ?? null;
  const legacy: RowRef[] = [];
  for (const [claimKey, claim] of input.filed) {
    if (claim.row.severity !== 'blocking' || attested.has(claimKey)) continue;
    if (delivered !== null && !delivered.has(claim.row.documentId)) continue;
    legacy.push({ activityType: claim.activityType, documentId: claim.row.documentId });
  }
  return owed.length > 0 || legacy.length > 0
    ? { rule: 'attestation_missing', rows: legacy, owed }
    : null;
};

// A dispute without a reason is a shrug; the producer cannot act on it.
const reasonRule: Rule = (input) => {
  const unreasoned = input.rows.filter(
    (row) =>
      row.assessment === 'disputed' && (row.reason === undefined || row.reason.trim() === ''),
  );
  return unreasoned.length > 0
    ? { rule: 'attestation_reason_missing', rows: refs(unreasoned) }
    : null;
};

// A confirm without a reason is a rubber stamp: nobody can tell what was checked (prod CR-5's
// consolidator confirmed 241 of 241 rows with none). The reason addresses what the producer
// answered — the location on a `holds`, the applicability on a `not_applicable`, the accepted
// decision on a `waived`. A row the judge contradicted is the next rule's: one denial, one
// correction.
const confirmReasonRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = confirmedAnswers(input)
    .filter(({ row }) => !nonEmpty(row.reason) && contradictedBy(input, row) === null)
    .map(({ row, answer }) => ({ ...ref(row), answered: answer.status }));
  return rows.length > 0 ? { rule: 'attestation_confirm_reason_missing', rows } : null;
};

// A confirm over the independent judge's `contradicts` (6.3) says why the answer holds anyway —
// whoever confirms it: a person owes no row, but the one it writes on a contradicted answer
// carries its reason. Only `contradicts`: an `unsupported` is attested as any other answer.
const contradictedConfirmRule: Rule = (input) => {
  const rows = confirmedAnswers(input).flatMap(({ row }) => {
    const call = contradictedBy(input, row);
    return call === null || nonEmpty(row.reason)
      ? []
      : [{ ...ref(row), sentence: call.sentence, quote: call.quote, dropped: call.dropped }];
  });
  return rows.length > 0 ? { rule: 'attestation_contradicted_confirm_reason_missing', rows } : null;
};

// The judge's `contradicts` on the answer a row attests, or null.
function contradictedBy(input: RuleInput, row: UpstreamConformance): ProducerJudgeCall | null {
  if (row.obligationId === undefined) return null;
  const call = input.judgeCalls.get(key(row.activityType, row.obligationId));
  return call?.call === 'contradicts' ? call : null;
}

// A confirmed `holds` says where the reviewer looked — one locator of the obligation's evidence
// kind, the producer's own if that is where it checked. An obligation with no evidence kind
// cites nothing, on either side.
const confirmLocatorRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = confirmedAnswers(input)
    .filter(
      ({ row, answer }) =>
        answer.status === 'holds' && answer.evidence !== 'none' && !nonEmpty(row.locator),
    )
    .map(({ row, answer }) => ({ ...ref(row), evidence: answer.evidence }));
  return rows.length > 0 ? { rule: 'attestation_confirm_locator_missing', rows } : null;
};

// A `confirmed` on a producer citation that no longer resolves in the review-time worktree
// (`lookupAtGate`, the path alone). Not checked when there is no snapshot, or the gate could not
// look.
const staleLocatorRule: Rule = (input) => {
  const stale = staleProducerLocators(input).filter(
    (cited) =>
      lookupAtGate(claimOfProducer(parseLocator(cited.locator), cited.activityType), input.ctx, {
        need: 'path',
        evidenceKind: 'cite_file',
      }).found === false,
  );
  return stale.length > 0 ? { rule: 'attestation_stale_locator', rows: stale } : null;
};

// The `cite_file` locator of each producer `holds` answer a row confirmed.
function staleProducerLocators(input: RuleInput): (RowRef & { locator: string })[] {
  return confirmedAnswers(input).flatMap(({ row, answer }) =>
    answer.status === 'holds' && answer.evidence === 'cite_file' && answer.locator !== null
      ? [{ ...ref(row), locator: answer.locator }]
      : [],
  );
}

// The reviewer's own locator names a path that is not in the worktree under review.
const locatorUnresolvedRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = input.locatorChecks
    .filter(({ check }) => check.outcome === 'unresolved')
    .map(({ row, locator }) => ({ ...ref(row), locator }));
  return rows.length > 0 ? { rule: 'attestation_locator_unresolved', rows } : null;
};

const locatorLineRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = input.locatorChecks.flatMap(({ row, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'line_out_of_range'
      ? [
          {
            ...ref(row),
            locator,
            line: check.failure.line,
            lineCount: check.failure.lineCount,
          },
        ]
      : [],
  );
  return rows.length > 0 ? { rule: 'attestation_locator_line_out_of_range', rows } : null;
};

const locatorQuoteMalformedRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = input.locatorChecks.flatMap(({ row, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'quote_malformed'
      ? [{ ...ref(row), locator }]
      : [],
  );
  return rows.length > 0 ? { rule: 'attestation_locator_quote_malformed', rows } : null;
};

const locatorQuoteMismatchRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = input.locatorChecks.flatMap(({ row, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'quote_mismatch'
      ? [{ ...ref(row), locator, line: check.failure.line, actual: check.failure.actual }]
      : [],
  );
  return rows.length > 0 ? { rule: 'attestation_locator_quote_mismatch', rows } : null;
};

// A named test is there — checked where the work's code exists (`codeExists`, a code review), as
// a doer's is; before the code, a test not written yet is not checked.
const locatorTestMissingRule: Rule = (input) => {
  if (!input.evidenced) return null;
  const rows = input.locatorChecks.flatMap(({ row, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'test_missing'
      ? [{ ...ref(row), locator, ...missingTestOf(check.failure) }]
      : [],
  );
  return rows.length > 0 ? { rule: 'attestation_locator_test_missing', rows } : null;
};

// For a producer without a list: a dispute is a defect in the work under review, and an approving
// verdict carrying one says two opposite things. A producer with a list is held to the verdict
// policy instead (`obligation-ledger-rule.ts`).
const disputedOnApproveRule: Rule = (input) => {
  if (!input.approves) return null;
  const disputed = legacyRows(input).filter((row) => row.assessment === 'disputed');
  return disputed.length > 0
    ? { rule: 'attestation_disputed_on_approve', rows: refs(disputed) }
    : null;
};

// ── claims (verified-review-cycle 3.5) ──────────────────────────────────────

// A challenge names a claim a producer this reviewer attests states — by producer and id.
const claimChallengeUnknownRule: Rule = ({ challenges, ctx }) => {
  if (challenges === null) return null;
  const unknown = challenges
    .filter((challenge) => claimOf(ctx, challenge.activityType, challenge.claimId) === null)
    .map((challenge) => ({ activityType: challenge.activityType, claimId: challenge.claimId }));
  if (unknown.length === 0) return null;
  const known = ctx.producers.flatMap((producer) =>
    (producer.claims ?? []).map((claim) => `${producer.activityType}/${claim.id}`),
  );
  return { rule: 'attestation_claim_challenge_unknown', challenges: unknown, known };
};

// A verified claim stands: a dispute resting on one the verifier found to hold is refused unless a
// challenge names that claim.
const claimDisputeWithoutChallengeRule: Rule = (input) => {
  if (input.challenges === null) return null;
  const challenged = new Set(
    input.challenges.map((challenge) => claimRefKey(challenge.activityType, challenge.claimId)),
  );
  const rows = disputedOnHeldClaims(input).filter(
    ({ claim }) => !challenged.has(claimRefKey(claim.claim.activityType, claim.claim.claimId)),
  );
  return rows.length > 0
    ? {
        rule: 'attestation_claim_dispute_without_challenge',
        rows: rows.map(({ row, claim }) => ({ ...ref(row), ...claim })),
      }
    : null;
};

// A challenge the verifier answered `holds` on the very places it gives: its answer stands, and
// the dispute resting on the claim is refused.
const claimChallengeAnsweredRule: Rule = (input) => {
  if (input.challenges === null) return null;
  const rows = disputedOnHeldClaims(input).flatMap(({ row, claim }) => {
    const challenge = input.challenges?.find(
      (one) => one.activityType === claim.claim.activityType && one.claimId === claim.claim.claimId,
    );
    if (challenge === undefined) return [];
    const answered = answeredChallengeOf(input.ctx, challenge);
    if (answered?.verdict !== 'holds') return [];
    return [
      {
        ...ref(row),
        ...claim,
        evidence: answered.evidence,
        answer: answered.reason ?? null,
      },
    ];
  });
  return rows.length > 0 ? { rule: 'attestation_claim_challenge_answered', rows } : null;
};

// Each disputed row against a listed producer, with the claim it rests on that the verifier found
// to hold: a `claim:` locator on the producer's answer to the obligation, or on the row itself — a
// bare one read as that producer's. A row resting on several: each.
function disputedOnHeldClaims(
  input: RuleInput,
): { row: UpstreamConformance; claim: RestingClaim }[] {
  return input.answers.flatMap(({ row, answer }) => {
    if (row.assessment !== 'disputed' || !input.lists.has(row.activityType)) return [];
    const cited = [row.locator, answer.locator, ...(answer.locators ?? [])];
    const seen = new Set<string>();
    return cited.flatMap((raw) => {
      if (raw === undefined || raw === null || raw.trim() === '') return [];
      const locator = claimOfProducer(parseLocator(raw), row.activityType);
      if (!isClaimLocator(locator) || locator.claim.producer === undefined) return [];
      const named = { activityType: locator.claim.producer, claimId: locator.claim.id };
      const namedKey = claimRefKey(named.activityType, named.claimId);
      if (seen.has(namedKey)) return [];
      seen.add(namedKey);
      const verdict = verdictOf(input.ctx, named.activityType, named.claimId);
      if (verdict?.verdict !== 'holds') return [];
      const claim = claimOf(input.ctx, named.activityType, named.claimId);
      return [
        {
          row,
          claim: { claim: named, statement: claim?.statement ?? null, evidence: verdict.evidence },
        },
      ];
    });
  });
}

// The claim a producer states, by id; null when that producer is not attested or states none so.
function claimOf(ctx: AttestationGateContext, producer: string, claimId: string): Claim | null {
  const id = claimId.toLowerCase();
  const found = ctx.producers
    .find((candidate) => candidate.activityType === producer)
    ?.claims?.find((claim) => claim.id.toLowerCase() === id);
  return found ?? null;
}

// The verdict a producer's delivery carries on one of its claims; undefined when none.
function verdictOf(
  ctx: AttestationGateContext,
  producer: string,
  claimId: string,
): ClaimVerdict | undefined {
  const id = claimId.toLowerCase();
  const verdicts = ctx.producers.find(
    (candidate) => candidate.activityType === producer,
  )?.claimVerdicts;
  return verdicts?.findLast((verdict) => verdict.claimId.toLowerCase() === id);
}

/**
 * The verifier's answer on one challenge, given on the very places it names now (3.5) — the
 * latest the submit gate put on (`challengeVerdicts`); undefined when it was not answered yet, or
 * only on other places.
 */
export function answeredChallengeOf(
  ctx: Pick<AttestationGateContext, 'challengeVerdicts'>,
  challenge: Pick<ClaimChallenge, 'activityType' | 'claimId' | 'locators'>,
): ChallengeVerdict | undefined {
  const locators = normalisedCounterEvidence(challenge.locators);
  const id = challenge.claimId.toLowerCase();
  return (ctx.challengeVerdicts ?? []).findLast(
    (answered) =>
      answered.producer === challenge.activityType &&
      answered.claimId.toLowerCase() === id &&
      sameLocators(normalisedCounterEvidence(answered.locators), locators),
  );
}

function sameLocators(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((locator, index) => locator === b.at(index));
}

function claimRefKey(producer: string, claimId: string): string {
  return `${producer}/${claimId.toLowerCase()}`;
}

const RULES: readonly Rule[] = [
  ledgerMismatchRule,
  perObligationRule,
  unknownRule,
  notOwedRule,
  duplicateRule,
  missingRule,
  reasonRule,
  confirmReasonRule,
  contradictedConfirmRule,
  confirmLocatorRule,
  staleLocatorRule,
  locatorUnresolvedRule,
  locatorLineRule,
  locatorQuoteMalformedRule,
  locatorQuoteMismatchRule,
  locatorTestMissingRule,
  disputedOnApproveRule,
  claimChallengeUnknownRule,
  claimDisputeWithoutChallengeRule,
  claimChallengeAnsweredRule,
];

const ANSWER_STATUSES: ReadonlySet<string> = new Set<ProducerAnswerStatus>([
  'holds',
  'not_applicable',
  'not_followed',
  'waived',
]);

/**
 * What the producer answered to the obligation (or, without a list, the document) a row attests:
 * an item's answer, or the row's own when it answers its document whole — a `waived` or
 * `not_applicable` row, or a `holds` row with no items. Null when the row names nothing this
 * producer filed, or a guideline (never attested).
 */
export function producerAnswerOf(
  producer: AttestedProducer,
  row: UpstreamConformance,
): ProducerAnswer | null {
  if (producer.ledger != null) {
    if (row.obligationId === undefined) return null;
    const obligation = producer.ledger.obligations.find((entry) => entry.id === row.obligationId);
    if (obligation?.documentId !== row.documentId || obligation.level === 'guideline') return null;
    const answer = producer.rows.find((entry) => entry.documentId === obligation.documentId);
    return {
      ...listedAnswerOf(answer, obligation),
      evidence: obligation.evidence,
      must: obligation.level === 'must',
    };
  }
  const claim = producer.rows.find((entry) => entry.documentId === row.documentId);
  if (claim === undefined) return null;
  const evidence = documentEvidenceSchema.safeParse(claim.evidence);
  return {
    status: claim.status,
    locator: claim.status === 'holds' && nonEmpty(claim.locator) ? claim.locator : null,
    evidence: evidence.success ? evidence.data : null,
    must: claim.severity === 'blocking',
  };
}

// A listed obligation's answer in its producer's row: its item's, or the row's own when the row
// answers its document whole.
function listedAnswerOf(
  answer: ProducerConformanceRow | undefined,
  obligation: Obligation,
): Pick<ProducerAnswer, 'status' | 'locator' | 'locators'> {
  if (answer === undefined) return { status: null, locator: null };
  if (answer.status !== 'holds') return { status: answer.status, locator: null };
  const items = answer.items ?? [];
  const item = items.find((entry) => entry.n === obligation.n);
  if (item === undefined) {
    return items.length === 0
      ? { status: 'holds', locator: nonEmpty(answer.locator) ? answer.locator : null }
      : { status: null, locator: null };
  }
  const status = ANSWER_STATUSES.has(item.status) ? (item.status as ProducerAnswerStatus) : null;
  const further = status === 'holds' ? furtherLocatorsOf(item) : [];
  return {
    status,
    locator: status === 'holds' && nonEmpty(item.locator) ? item.locator : null,
    ...(further.length > 0 && { locators: further }),
  };
}

// Each row that names something a producer answered, with that answer, in row order.
function attestedAnswers(
  rows: readonly UpstreamConformance[],
  ctx: AttestationGateContext,
): AttestedAnswer[] {
  const producers = new Map(ctx.producers.map((producer) => [producer.activityType, producer]));
  return rows.flatMap((row) => {
    const producer = producers.get(row.activityType);
    const answer = producer === undefined ? null : producerAnswerOf(producer, row);
    return answer === null ? [] : [{ row, answer }];
  });
}

function confirmedAnswers(input: RuleInput): AttestedAnswer[] {
  return input.answers.filter(({ row }) => row.assessment === 'confirmed');
}

// The check of each confirmed `holds` row's own locator: its path is looked up first
// (`lookupAtGate`: the bytes read at submit, then the listing or the snapshot — none: not
// checked) — then its content is checked by the obligation's evidence kind. A locator echoing a
// producer citation the stale-locator rule already refuses is left to that rule: one denial, one
// correction.
function reviewerLocatorChecks(
  answers: readonly AttestedAnswer[],
  ctx: AttestationGateContext,
): LocatorCheck[] {
  return answers.flatMap(({ row, answer }): LocatorCheck[] => {
    if (row.assessment !== 'confirmed' || answer.status !== 'holds') return [];
    if (!nonEmpty(row.locator)) return [];
    const locator = row.locator;
    const { evidence } = answer;
    // A named test's file is the test check's to look for (a missing one is a missing test). A
    // bare claim is the producer's the row is about.
    const named =
      evidence === null || evidence === 'name_test' ? null : locatorOf(evidence, locator);
    const cited = named === null ? null : claimOfProducer(named, row.activityType);
    const lookedUp =
      evidence === null || cited === null
        ? null
        : lookupAtGate(cited, ctx, { need: 'path', evidenceKind: evidence });
    const found = lookedUp?.found === true;
    if (cited !== null && lookedUp?.found === false) {
      const echoesStale =
        answer.evidence === 'cite_file' &&
        answer.locator !== null &&
        sameCitation(claimOfProducer(parseLocator(answer.locator), row.activityType), cited);
      return echoesStale
        ? []
        : [{ row, locator, evidence, found, check: { outcome: 'unresolved' } }];
    }
    const check: EvidenceCheck =
      evidence === null
        ? { outcome: 'not_checked', reason: 'kind_unchecked' }
        : checkEvidence(evidence, locator, ctx, row.documentId);
    return [{ row, locator, evidence, found, check }];
  });
}

// Whether two citations name one thing, as the stale-locator rule refuses it: one claim (by its
// key), or one path — two claims of different keys, or a claim and a path, are not.
function sameCitation(a: Locator, b: Locator): boolean {
  if (isClaimLocator(a) || isClaimLocator(b)) {
    return isClaimLocator(a) && isClaimLocator(b) && claimKey(a.claim) === claimKey(b.claim);
  }
  return a.path === b.path;
}

// What a locator of this evidence kind names, as its path is looked up (`parseLocator`): a
// `cite_file`'s locator (a dash's text a hint, never part of the path), a `quote_line`'s when it is
// one (null when the quote does not parse — the content check says so), a `name_test`'s (the
// test's file, or a bare name). `none` names nothing.
function locatorOf(evidence: DocumentEvidence, locator: string): Locator | null {
  switch (evidence) {
    case 'cite_file':
    case 'name_test': {
      return parseLocator(locator);
    }
    case 'quote_line': {
      return quotedLocatorOf(locator);
    }
    case 'none': {
      return null;
    }
  }
}

// ── verified (in-session-doer-validation 6.2) ───────────────────────────────
//
// What the rule checked of a reviewer's own locator, stamped by each review contract's
// `toOutput` onto the rows it hoists — the doer side's per-item `verified`, on the attestation.
// `checked` only where something concrete was verified: the content check ran and passed (a
// line in range, a quote at its line, a named test found — 1.5), or a locator naming no line
// found its path in the bytes read at submit or a real snapshot. A failed read, a cap reached,
// no snapshot, a test name the code cannot tell is there, a locator on anything but a confirmed
// `holds` — `not_checked`. A row that cites nothing carries no `verified`, nor does one stored
// before.

export type VerifiedUpstreamConformance = UpstreamConformance & {
  verified?: DocumentVerification;
};

/** The rows, each carrying a locator stamped with what the rule checked of it. */
export function stampAttestationVerification(
  rows: readonly UpstreamConformance[],
  ctx: AttestationGateContext,
): VerifiedUpstreamConformance[] {
  const checks = new Map(
    reviewerLocatorChecks(attestedAnswers(rows, ctx), ctx).map((entry) => [entry.row, entry]),
  );
  return rows.map((row) => {
    if (!nonEmpty(row.locator)) return row;
    const entry = checks.get(row);
    return { ...row, verified: entry === undefined ? 'not_checked' : verificationOf(entry) };
  });
}

function verificationOf(entry: LocatorCheck): DocumentVerification {
  const { check } = entry;
  if (check.outcome === 'passed') return 'checked';
  if (check.outcome !== 'not_checked' || check.reason !== 'no_line') return 'not_checked';
  return entry.evidence === 'cite_file' && entry.found ? 'checked' : 'not_checked';
}

function nonEmpty(text: string | undefined): text is string {
  return text !== undefined && text.trim() !== '';
}

function refs(rows: readonly UpstreamConformance[]): RowRef[] {
  return rows.map((row) => ref(row));
}

function key(activityType: string, id: string): string {
  return `${activityType}/${id}`;
}

function ref(row: UpstreamConformance): RowRef {
  return {
    activityType: row.activityType,
    documentId: row.documentId,
    ...(row.obligationId !== undefined && { obligationId: row.obligationId }),
  };
}

function list(rows: readonly RowRef[]): string {
  return rows.map((row) => `${row.activityType}:${row.obligationId ?? row.documentId}`).join(', ');
}

// The values a refusal names as the ones there are (model-step-tools 2.6), the first forty.
const KNOWN_LISTED = 40;
function knownList(known: readonly string[], none: string): string {
  if (known.length === 0) return none;
  return `one of ${andMore(
    known.map((id) => `\`${id}\``),
    KNOWN_LISTED,
  ).join(', ')}`;
}

// The corrective deny voice ("…, then re-submit") — one renderer for every review, so an
// attestation denial reads the same everywhere.
export function renderAttestationFinding(finding: AttestationFinding): string {
  switch (finding.rule) {
    case 'attestation_ledger_mismatch': {
      return `The obligation list of ${finding.producers.join(', ')} under review is not the list you were shown — its digest does not match. This is Rogo's fault, not yours: re-submit once; if it is refused again, stop and say so in your summary.`;
    }
    case 'attestation_per_obligation': {
      return `upstreamConformance attests ${list(finding.rows)} per document, but that producer answered a list of obligations. Attest each obligation on its list by obligationId (\`<documentId>#<n>\`), then re-submit.`;
    }
    case 'attestation_unknown': {
      return `upstreamConformance names row(s) no producer filed: ${list(finding.rows)}. Attest only the obligations on the lists under "Obligations you attest" (activityType, obligationId and its documentId exactly as listed), or a producer row shown under the prior outputs — ${knownList(finding.known, 'none is owed here')} — then re-submit.`;
    }
    case 'attestation_not_owed': {
      return `upstreamConformance attests guideline obligation(s) ${list(finding.rows)}. A guideline is listed, never attested or disputed — drop those rows, then re-submit.`;
    }
    case 'attestation_duplicate': {
      return `upstreamConformance attests ${list(finding.rows)} more than once. One row per obligation, then re-submit.`;
    }
    case 'attestation_missing': {
      const owed = finding.owed.map(
        (item) => `- ${item.activityType}:${item.id} [${item.level}] ${truncate(item.text, 160)}`,
      );
      const legacy =
        finding.rows.length === 0 ? [] : [`- BLOCKING producer rows: ${list(finding.rows)}`];
      return `Your submission is missing an upstreamConformance row for:\n${[...owed, ...legacy].join('\n')}\nConfirm each one you checked — with your reason, and on a holds your locator — or dispute it with a reason, then re-submit.`;
    }
    case 'attestation_reason_missing': {
      return `upstreamConformance disputes ${list(finding.rows)} but gives no reason. Say what does not hold, then re-submit.`;
    }
    case 'attestation_confirm_reason_missing': {
      const rows = finding.rows.map((row) => `${list([row])} (${answeredAs(row.answered)})`);
      return `upstreamConformance confirms ${rows.join(', ')} but gives no reason. A confirm says what you checked: on a holds, what the location you looked at shows that meets the obligation; on a not_applicable, why the obligation does not apply to this change; on a waived, the accepted decision it rests on. Add the reason, then re-submit.`;
    }
    case 'attestation_contradicted_confirm_reason_missing': {
      const rows = finding.rows.map((row) => `- ${list([row])}, ${judgeCallLine(row)}`);
      return `upstreamConformance confirms what the independent judge called contradicts, but gives no reason:\n${rows.join('\n')}\nA confirm over the judge's contradicts says why the answer holds anyway: what you checked at the location, and what the judge's reading misses. If the judge is right, dispute the row instead, saying what does not hold. Add the reason, then re-submit.`;
    }
    case 'attestation_confirm_locator_missing': {
      const rows = finding.rows.map((row) =>
        row.evidence === null ? list([row]) : `${list([row])} (evidence "${row.evidence}")`,
      );
      return `upstreamConformance confirms ${rows.join(', ')}, which the producer answered holds, but gives no locator of your own. Say where you looked — one locator of the obligation's evidence kind, the producer's own if that is where you checked — then re-submit.`;
    }
    case 'attestation_locator_unresolved': {
      const cited = finding.rows.map((row) => `${list([row])} citing "${row.locator}"`);
      return `upstreamConformance confirms ${cited.join(', ')}, but that path does not exist in the worktree under review. Cite where you actually looked — a path that is there — or dispute the row if the evidence is gone, then re-submit.`;
    }
    case 'attestation_locator_line_out_of_range': {
      const cited = finding.rows.map(
        (row) =>
          `${list([row])} citing "${row.locator}", but that file has ${String(row.lineCount)} line${row.lineCount === 1 ? '' : 's'}`,
      );
      return `upstreamConformance confirms ${cited.join('; ')}. Cite the line the evidence is on now, then re-submit.`;
    }
    case 'attestation_locator_quote_malformed': {
      const cited = finding.rows.map((row) => `${list([row])} with "${row.locator}"`);
      return `upstreamConformance confirms ${cited.join(', ')}, which is not a quote_line locator. Give one \`path:line — quoted text\`: the file, the line number, and the text as it reads on that line, then re-submit.`;
    }
    case 'attestation_locator_quote_mismatch': {
      const cited = finding.rows.map(
        (row) =>
          `${list([row])} quoting "${row.locator}", but that text is not within ${String(QUOTE_LINE_WINDOW)} lines of line ${String(row.line)}, which reads: ${row.actual === '' ? '(an empty line)' : JSON.stringify(row.actual)}`,
      );
      return `upstreamConformance confirms ${cited.join('; ')}. Quote the text as the file has it, at the line it is on — or dispute the row if the obligation no longer holds there — then re-submit.`;
    }
    case 'attestation_locator_test_missing': {
      const cited = finding.rows.map((row) => `${list([row])} names ${missingTestLine(row)}`);
      return `upstreamConformance confirms ${cited.join('; ')}. Name the test you checked as it is there — \`path — title\`, the title exactly as its \`it(\` or \`test(\` call spells it — or dispute the row if the test is not there, then re-submit.`;
    }
    case 'attestation_stale_locator': {
      const cited = finding.rows.map((row) => `${list([row])} (cites "${row.locator}")`);
      return `upstreamConformance confirms ${cited.join(', ')}, but the cited path does not exist in the worktree under review. A confirmed cannot rest on a path that is not there, whatever its reason says: dispute the row, saying the cited path is gone, then re-submit.`;
    }
    case 'attestation_disputed_on_approve': {
      return `This verdict approves while disputing ${list(finding.rows)}. A disputed claim is a defect in the work under review: return a revising verdict, or withdraw the dispute, then re-submit.`;
    }
    case 'attestation_claim_challenge_unknown': {
      const named = finding.challenges.map((claim) => `\`${claimName(claim)}\``).join(', ');
      return `claimChallenges names ${named}, which no producer you attest states. Name a claim exactly as listed under its producer's claims — its activityType and claimId: ${knownList(finding.known, 'no producer you attest states a claim')} — then re-submit.`;
    }
    case 'attestation_claim_dispute_without_challenge': {
      const rows = finding.rows.map((row) => `- ${list([row])}, resting on ${restingLine(row)}`);
      return `upstreamConformance disputes what rests on a claim the verifier found to hold:\n${rows.join('\n')}\nA verified claim stands — you do not re-derive it. If you hold it is false, add a \`claimChallenges\` entry naming it — \`{ activityType, claimId, locators }\`, the \`path:line\` places that show it does not hold, no argument: the verifier reads them and answers again, and its answer stands. Otherwise confirm the obligation, or dispute it on a ground that does not rest on that claim, then re-submit.`;
    }
    case 'attestation_claim_challenge_answered': {
      const rows = finding.rows.map((row) => {
        const answer =
          row.answer === null
            ? ''
            : ` It found: ${JSON.stringify(truncate(row.answer, CLAIM_TEXT_MAX_CHARS))}.`;
        return `- ${list([row])}, resting on ${restingLine(row)}.${answer}`;
      });
      return `The verifier read the places your challenge gave and finds the claim holds:\n${rows.join('\n')}\nIts answer stands. Drop that challenge, and confirm the obligation — or dispute it on a ground that does not rest on that claim — then re-submit.`;
    }
  }
}

// The most of a claim's statement or the verifier's answer a denial re-emits, and the places shown.
const CLAIM_TEXT_MAX_CHARS = 240;
const CLAIM_SPANS_SHOWN = 6;

// A place of a verdict's evidence, `path` or `path:line`.
function spanAt(span: ClaimEvidenceSpan): string {
  return span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
}

function claimName(claim: ClaimRefOf): string {
  return `claim:${claim.activityType}/${claim.claimId}`;
}

// A claim a row rests on, as a denial names it: `claim:<producer>/<id>` "statement" (holds at …).
function restingLine(row: RestingClaim): string {
  const statement =
    row.statement === null
      ? ''
      : ` ${JSON.stringify(truncate(row.statement, CLAIM_TEXT_MAX_CHARS))}`;
  const spans = row.evidence.slice(0, CLAIM_SPANS_SHOWN).map((span) => `\`${spanAt(span)}\``);
  const more =
    row.evidence.length > CLAIM_SPANS_SHOWN
      ? ` and ${String(row.evidence.length - CLAIM_SPANS_SHOWN)} more`
      : '';
  const at = spans.length === 0 ? '' : ` — it rests on ${spans.join(', ')}${more}`;
  return `\`${claimName(row.claim)}\`${statement}${at}`;
}

// What a producer answered, as a denial names it.
function answeredAs(status: ProducerAnswerStatus | null): string {
  return status === null ? 'the producer gave no answer' : `the producer answered ${status}`;
}

// The most of a judge's sentence or quote a denial re-emits.
const JUDGE_TEXT_MAX_CHARS = 300;

// What the judge said of one answer, as a denial names it.
function judgeCallLine(row: Pick<ProducerJudgeCall, 'sentence' | 'quote' | 'dropped'>): string {
  const said =
    row.sentence === null
      ? 'the judge gave no sentence'
      : `the judge said: ${JSON.stringify(truncate(row.sentence, JUDGE_TEXT_MAX_CHARS))}`;
  const quoted =
    row.quote === null
      ? ''
      : `, quoting ${JSON.stringify(truncate(row.quote, JUDGE_TEXT_MAX_CHARS))}`;
  const unseen = row.dropped ? ' (the producer was never shown this call)' : '';
  return `${said}${quoted}${unseen}`;
}
