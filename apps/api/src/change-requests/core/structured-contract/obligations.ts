import { decisionRefusal } from '../review-protocol/finding-decisions.js';
import {
  recordedCompletionFailedList,
  recordedCompletionGateFindings,
} from './recorded-completion.js';
// The obligation ledger at the submit gate (design-review-convergence 7.2–7.6) — the two
// capabilities a contract declares, and the ONE place the ledger rule is appended to a contract's
// gate and its list stamped on the output. Nothing here branches on an activity type: a contract
// is a doer because it declares `answersObligations`, a reviewer because it declares
// `attestsObligations`, and each adapts its own payload shape (I, D).
//
//   doer      answers every `must` / `explain` obligation on its list; its output carries the
//             list it answered (`obligationLedger`: digest + obligations), stamped by the system
//   reviewer  attests every `must` / `explain` obligation on each producer's stamped list; its
//             output carries the digest of each list it attested (`attestedLedgers`)
//
// The rule is `governance/core/obligation-ledger/obligation-ledger-rule.ts`; its findings become
// this gate's `{ code, reason }` here, merged with the contract's own into one denial.

import type { ClaimChallenge } from '@rogo/api-schemas';
import {
  CLAIM_CHALLENGES_OUTPUT_KEY,
  CLAIM_VERDICTS_OUTPUT_KEY,
  deliverySideOf,
} from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { CarriedConfirm } from '../../../governance/core/obligation-ledger/attestation-rule.js';
import type { CitablePath } from '../../../governance/core/obligation-ledger/citable.js';
import { citableFileOf } from '../../../governance/core/obligation-ledger/citable.js';
import type { DocumentScriptResult } from '../../../governance/core/obligation-ledger/document-checks.js';
import type { EvidenceReads } from '../../../governance/core/obligation-ledger/evidence-reads.js';
import {
  answerEvidenceReads,
  attestationEvidenceReads,
  mergeEvidenceReads,
} from '../../../governance/core/obligation-ledger/evidence-reads.js';
import { obligationLevelOn } from '../../../governance/core/obligation-ledger/level.js';
import type {
  LedgerGateFields,
  ObligationGateContext,
  VerdictPolicy,
} from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  doerLedgerOf,
  withWrittenWork,
} from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Listing, SourceEntry } from '../../../shared/core/domain/citation/index.js';
import { upstreamClaimCatalogue } from '../../../shared/core/domain/citation/index.js';
import { blockingFindings, type CheckResult, withCheckWaiver } from '../doer-reviewer/check.js';
import { amendDelivery, inDeliveryLayout } from '../doer-reviewer/delivery.js';
import { type RecordedCheck, recordedChecksOf } from '../doer-reviewer/recorded-checks.js';
import type { StructuredOutput } from '../domain/activity-output.js';
import { priorOutputTypeOf } from '../domain/prior-output.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { ProtocolContractLookup } from '../review-protocol/deliveries.js';
import {
  ESCAPED_FINDINGS_KEY,
  escapedEntriesOf,
  escapeGateFindings,
} from '../review-protocol/escape-rule.js';
import type { FailedEntry } from '../review-protocol/failed-list.js';
import {
  FAILED_LIST_KEY,
  GATE_FAILED_LIST_KEY,
  reviewerFailedEntries,
} from '../review-protocol/failed-list.js';
import { FindingHandoffError } from '../review-protocol/finding-projection.js';
import { findingTargetsOf } from '../review-protocol/finding-target.js';
import { carriedConfirmsField } from '../review-protocol/recheck.js';
import {
  OUT_OF_BOUNDS_KEY,
  outOfBoundsOf,
  reviseScopeFindings,
} from '../review-protocol/revise-scope-rule.js';
import type { FindingLevelOf } from '../review-protocol/rule.js';
import { protocolGateFindings } from '../review-protocol/rule.js';
import { settledGateFindings } from '../review-protocol/settled-upstream.js';
import { claimsCheck } from './checks/claims.js';
import { obligationLedgerCheck } from './checks/obligation-ledger.js';
import { claimCatalogueFor, statedClaimsOf, upstreamClaimDeliveries } from './claim-catalogue.js';
import { deliveredClaimChallenges } from './claim-challenges.js';
import { claimFactsOf } from './claim-facts.js';
import { claimsToCheckOf } from './claim-rule.js';
import type { GateFinding, GateItemRef } from './gate-findings.js';
import { GATE_REFUSED_CODE, gateReasonOf, obligationIdsOf, uniqueCodes } from './gate-findings.js';
import type { LedgerCapable } from './ledger-capable.js';
import { CARRIED_ANSWERS_KEY, carriedAnswersOf } from './revise-carry.js';

export {
  ledgerFindingObligationIds,
  obligationGateFindings,
} from './checks/obligation-ledger.js';
// The ledger capabilities and the ledger rule's findings, declared and run by the registered
// obligation-ledger check (design-levels-adoption 1.3) — read here, as ever.
export type { AnswersObligations, AttestsObligations, LedgerCapable } from './ledger-capable.js';

import {
  deliveredClaimVerdicts,
  deliveredValidation,
  judgedAnswersOf,
  VALIDATION_OUTPUT_KEY,
  type ValidationRecord,
} from './validation-record.js';

// The judging slice of a contract: its own gate, the ledger capabilities, and the review
// protocol (design-review-convergence 8.3).
export interface JudgedContract<TPayload, TGateCtx> extends LedgerCapable<TPayload, TGateCtx> {
  recordedCompletion?: import('../doer-reviewer/recorded-check-completion.js').RecordedCompletionCapability<TPayload>;
  gate(payload: TPayload, ctx: TGateCtx): string | null;
  gateFindings?(payload: TPayload, ctx: TGateCtx): readonly GateFinding[];
  // Its work is the worktree (`StructuredContract.writesWorktree`): a revise's changes are read
  // from the tree too (obligation-list-review-and-scoped-revision 3.5).
  writesWorktree?: boolean;
}

// A coherence refusal: the corrective prose the model is shown, the codes of the rules it names
// (design-review-convergence 1.1), and the obligations its findings name (in-session-doer-
// validation 1.6) — absent when they name none.
export interface GateRefusal {
  checks?: { checkId: string; codes: string[] }[];
  reason: string;
  codes: string[];
  obligationIds?: string[];
  items?: { code: string; item: GateItemRef }[];
}

// ── The evidence reads (in-session-doer-validation 1.1) ─────────────────────
//
// What a submission's answers cite is read at submit, by capability: a doer's `holds` answers
// (`answersObligations`), the producer answers a reviewer confirmed (`attestsObligations`). These
// two say WHICH files and hand the bytes to the rules; the reading itself is the submit gate's
// (`judgedGateContext`), through the submit's one worktree reader.

/**
 * The files this submission's evidence is read from, `must` answers first; null for a contract
 * with neither ledger capability.
 */
export function evidenceReadsOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): EvidenceReads | null {
  const doer = contract.answersObligations;
  const reviewer = contract.attestsObligations;
  if (doer === undefined && reviewer === undefined) return null;
  const sides: EvidenceReads[] = [];
  if (doer !== undefined) {
    const written = (doer.citablePaths?.(payload, ctx) ?? []).map((citable) =>
      citableFileOf(citable),
    );
    sides.push(answerEvidenceReads(doer.answersOf(payload), doer.contextOf(ctx).answers, written));
  }
  if (reviewer !== undefined) {
    sides.push(
      attestationEvidenceReads(
        reviewer.attestationsOf(payload),
        reviewer.contextOf(ctx).attestation,
      ),
    );
  }
  return mergeEvidenceReads(...sides);
}

/**
 * Whether the submit gate takes the work's listing (in-session-doer-validation 1.5, 3.1): only
 * where a side's work is code (`codeExists`), and there is something to look up in it — a named
 * test (to tell a test file that is not there from one not read, and to search for a bare name),
 * or a delivered document the payload answers `holds` whose own check is a pattern.
 */
export function workListingWanted<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
  reads: EvidenceReads | null,
): boolean {
  const doer = contract.answersObligations;
  const doerCode = doer?.codeExists === true;
  if (!doerCode && contract.attestsObligations?.codeExists !== true) return false;
  if (reads?.namesTests === true) return true;
  if (!doerCode) return false;
  const profile = doer.contextOf(ctx).answers.profile;
  const held = new Set(
    doer
      .answersOf(payload)
      .filter((row) => row.status === 'holds')
      .map((row) => row.documentId),
  );
  return (profile?.entries ?? []).some(
    (entry) =>
      held.has(entry.id) &&
      (entry.check?.runner === 'path_exists' || entry.check?.runner === 'glob_absent'),
  );
}

// What the submit gate saw of the work beyond the cited bytes (in-session-doer-validation 1.5,
// Phase 3): `files`, its listing at submit (null: it could not be taken); `documentScripts`, the
// allowlisted scripts' results on the work as it is now; `listing`, the worktree's typed listing
// at submit (one-citation-reader-and-shared-helpers 3.7), what a cited path the gate did not read
// is looked up in, on both sides (null: it could not be taken). Each absent: not taken.
export interface SubmittedWork {
  files?: ReadonlySet<string> | null;
  documentScripts?: ReadonlyMap<string, DocumentScriptResult>;
  listing?: Listing | null;
}

// The context with what was read, and the ledger side(s) it could not hand it to.
export interface EvidenceContext<TGateCtx> {
  ctx: TGateCtx;
  unreached: ('answers' | 'attestation')[];
}

/**
 * The gate context with what this submission brings on it, for its rules and its output's stamp
 * alike (in-session-doer-validation 1.1, 1.6): for a doer, `documents.written` — the files the
 * payload itself writes (`citablePaths`, through `withWrittenWork`, the rule's own) — and
 * `documents.contents`; for a reviewer, `attestation.contents`. A doer's `documents.claims` is the
 * claim catalogue its citations resolve against (verified-review-cycle 1.4): the claims its payload
 * states (`claimsOf`, rendered in `written`) over the upstream ones the context was built with
 * (`withUpstreamClaims`) — put on whenever the doer side is reached, empty when nothing is stated,
 * so an unknown claim is the doer's miss. `contents`: the evidence read at
 * submit (`SourceEntry`s by path); absent, nothing was read and only `written` is put on. The
 * worktree's typed listing at submit (`work.listing`) goes on both sides as `listing`. A side whose work is code
 * (`codeExists`) is also told so, with the work's listing (`work.files`, for a doer adjusted by
 * the files its payload writes and removes) and, for a doer, the scripts' results
 * (`work.documentScripts`). These are the fields a
 * `contextOf` hands the rules (`LedgerGateFields`, read by `ledgerContextOf`): a side is filled
 * only when its `contextOf` reads exactly that field; one that reads its context elsewhere, with
 * something to hand it, is named in `unreached` and left as it was — not checked, never a denial.
 * Nothing to put on: the context itself.
 */
export function withEvidenceContents<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
  contents?: ReadContents,
  work: SubmittedWork = {},
): EvidenceContext<TGateCtx> {
  const doer = contract.answersObligations;
  const reviewer = contract.attestsObligations;
  const fields = isObject(ctx) ? ctx : null;
  const written = doer?.citablePaths?.(payload, ctx) ?? [];
  const { doerWork, reviewerWork } = codeWorkOfSides(contract, payload, written, work);
  const read = { ...contentsField(contents), ...listingField(work) };
  const anyRead = Object.keys(read).length > 0;
  const ownClaims = doer === undefined ? [] : statedClaimsOf(contract, payload);
  const forAnswers =
    doer !== undefined &&
    (anyRead ||
      written.length > 0 ||
      doerWork !== undefined ||
      ownClaims.length > 0 ||
      fields?.documents?.claims !== undefined);
  const forAttestation = reviewer !== undefined && (anyRead || reviewerWork !== undefined);
  const answers = forAnswers
    ? fieldRead(fields?.documents, () => doer.contextOf(ctx).answers)
    : undefined;
  const attests = forAttestation
    ? fieldRead(fields?.attestation, () => reviewer.contextOf(ctx).attestation)
    : undefined;
  const unreached: EvidenceContext<TGateCtx>['unreached'] = [];
  if (forAnswers && answers === undefined) unreached.push('answers');
  if (forAttestation && attests === undefined) unreached.push('attestation');
  if (fields === null || (answers === undefined && attests === undefined)) {
    return { ctx, unreached };
  }
  return {
    ctx: {
      ...fields,
      ...(answers !== undefined && {
        documents: withWrittenWork(
          {
            ...answers,
            ...read,
            ...doerWork,
            claims: claimCatalogueFor(
              contract,
              payload,
              written.map((citable) => citableFileOf(citable)),
              answers.claims,
              claimFactsOf(ctx),
            ),
          },
          written,
        ),
      }),
      ...(attests !== undefined && {
        attestation: { ...attests, ...read, ...reviewerWork },
      }),
    },
    unreached,
  };
}

/**
 * The gate context with the claims every earlier delivery of the change request states
 * (verified-review-cycle 1.4, `claim-catalogue.ts`), keyed `<producer>/<id>`: on a doer's
 * `documents.claims` — less its own activity type's, which its own claims replace at submit
 * (`withEvidenceContents`) — and on a reviewer's `attestation.claims`, every producer's. Put on
 * once, where the gate context is built. A side whose `contextOf` reads its context elsewhere is
 * left as it was (its claim citations not checked). Nothing to put on: the context itself.
 */
export function withUpstreamClaims<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  ctx: TGateCtx,
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>,
): TGateCtx {
  const doer = contract.answersObligations;
  const reviewer = contract.attestsObligations;
  if (doer === undefined && reviewer === undefined) return ctx;
  const fields = isObject(ctx) ? ctx : null;
  if (fields === null) return ctx;
  const deliveries = upstreamClaimDeliveries(priorOutputs, lookup);
  const answers =
    doer === undefined ? undefined : fieldRead(fields.documents, () => doer.contextOf(ctx).answers);
  const attests =
    reviewer === undefined
      ? undefined
      : fieldRead(fields.attestation, () => reviewer.contextOf(ctx).attestation);
  if (answers === undefined && attests === undefined) return ctx;
  const own = contract.activityType;
  return {
    ...fields,
    ...(answers !== undefined && {
      documents: {
        ...answers,
        claims: upstreamClaimCatalogue(deliveries.filter((one) => one.producer !== own)),
      },
    }),
    ...(attests !== undefined && {
      attestation: { ...attests, claims: upstreamClaimCatalogue(deliveries) },
    }),
  };
}

// What was read at submit, by path, as the citation reader holds it (a plain string a file's bytes,
// null a read that failed) — the rules' `contents`.
type ReadContents = ReadonlyMap<string, SourceEntry | string | null>;

// `contents`, when something was read.
function contentsField(contents: ReadContents | undefined): { contents?: ReadContents } {
  return contents === undefined ? {} : { contents };
}

// `listing`, when the worktree's typed listing was taken (or tried: null).
function listingField(work: SubmittedWork): { listing?: Listing | null } {
  return work.listing === undefined ? {} : { listing: work.listing };
}

// The work-at-submit fields of each side whose work is code (`codeExists`); undefined for a side
// whose work is not. A reviewer is handed the listing, never the doer's scripts.
function codeWorkOfSides<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  written: readonly CitablePath[],
  work: SubmittedWork,
): {
  doerWork: ReturnType<typeof codeWorkOf> | undefined;
  reviewerWork: ReturnType<typeof codeWorkOf> | undefined;
} {
  const doer = contract.answersObligations;
  const listing: SubmittedWork = work.files === undefined ? {} : { files: work.files };
  return {
    doerWork:
      doer?.codeExists === true
        ? codeWorkOf(work, written, doer.removedPaths?.(payload) ?? [])
        : undefined,
    reviewerWork:
      contract.attestsObligations?.codeExists === true ? codeWorkOf(listing, [], []) : undefined,
  };
}

// The work-at-submit fields of a side whose work is code: the listing with what the payload
// writes added and what it removes taken out — a null listing stays null (not checked).
function codeWorkOf(
  work: SubmittedWork,
  written: readonly CitablePath[],
  removed: readonly string[],
): {
  codeExists: true;
  workFiles?: ReadonlySet<string> | null;
  documentScripts?: ReadonlyMap<string, DocumentScriptResult>;
} {
  const { files } = work;
  let workFiles = files;
  if (files != null && (written.length > 0 || removed.length > 0)) {
    const adjusted = new Set(files);
    for (const citable of written) adjusted.add(citableFileOf(citable).path);
    for (const relPath of removed) adjusted.delete(normalizeRepoPath(relPath) ?? relPath);
    workFiles = adjusted;
  }
  return {
    codeExists: true,
    ...(workFiles !== undefined && { workFiles }),
    ...(work.documentScripts !== undefined && { documentScripts: work.documentScripts }),
  };
}

// The gate context's field, when the side's `contextOf` hands the rules exactly it (checked by
// identity); undefined when it is absent or the side reads its context elsewhere.
function fieldRead<TField>(field: TField | undefined, read: () => unknown): TField | undefined {
  return field !== undefined && read() === field ? field : undefined;
}

/**
 * The gate context with the confirms a reviewer carries (obligation-list-review-and-scoped-
 * revision 4.3) on its attestation context (`AttestationGateContext.carried`), where its
 * `contextOf` reads exactly that field — the one `missingRule` narrows by. Nothing carried, or a
 * reviewer that reads its context elsewhere: the context itself (nothing narrows; the whole list
 * stays owed).
 */
export function withCarriedConfirms<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  ctx: TGateCtx,
  carried: readonly CarriedConfirm[],
): TGateCtx {
  const reviewer = contract.attestsObligations;
  if (reviewer === undefined || carried.length === 0) return ctx;
  const fields = isObject(ctx) ? ctx : null;
  const attests = fieldRead(fields?.attestation, () => reviewer.contextOf(ctx).attestation);
  if (fields === null || attests === undefined) return ctx;
  return { ...fields, attestation: { ...attests, carried: [...carried] } };
}

// A gate context is an object whose ledger fields, where it has them, are `LedgerGateFields`'s —
// what every ledger contract's `contextOf` (`ledgerContextOf`) reads. Whether a side's
// `contextOf` really reads that field is checked by identity above, not assumed.
function isObject<TGateCtx>(ctx: TGateCtx): ctx is TGateCtx & LedgerGateFields {
  return Boolean(ctx) && typeof ctx === 'object';
}

/**
 * The whole coherence judgement of a submission: the contract's gate, plus the ledger rule when
 * the contract declares a ledger capability and the review protocol's rule when it declares
 * `reviewProtocol` (design-review-convergence 8.3), on a doer's revise the scope rule
 * (`revise-scope-rule.ts`), and the claim rule on the claims a doer states (`claim-rule.ts`,
 * verified-review-cycle 2.3) — one denial carrying every finding of them all, or null. The ONE function the submit tool's gate and the engine's judgement of every
 * submission go through, so the two never disagree. When only the contract's gate refuses, its
 * prose is returned exactly as it wrote it.
 */
export function judgeGate<TPayload, TGateCtx>(
  contract: JudgedContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): GateRefusal | null {
  const reason = contract.gate(payload, ctx);
  const own = reason === null ? [] : ownFindings(contract, payload, ctx, reason);
  const handoff = pinnedHandoffRefusal(contract, payload, ctx);
  const ledger = [
    ...(handoff === null ? [] : [{ code: 'invalid_finding_handoff', reason: handoff }]),
    ...recordedCompletionGateFindings(contract, payload, ctx),
    // The registered obligation-ledger check (`checks/obligation-ledger.ts`).
    ...blockingFindings(
      obligationLedgerCheck,
      withCheckWaiver(obligationLedgerCheck.run({ contract, payload }, ctx), ctx),
    ),
    ...protocolGateFindings(contract.reviewProtocol, payload, ctx, findingLevelOf(contract, ctx)),
    // A new blocking finding on a part that did not change is an escape (verified-review-cycle 5.7).
    ...escapeGateFindings(contract.reviewProtocol, payload, ctx),
    // An item an earlier gate settled is not disputed here (verified-review-cycle 7.1).
    ...settledGateFindings(contract.reviewProtocol, contract.attestsObligations, payload, ctx),
    // A revise stays inside what its failed list bounds (obligation-list-review-and-scoped-
    // revision 3.4) — keyed on the doer's `reviewProtocol`, active only on a revise.
    ...reviseScopeFindings(contract, payload, ctx),
    // The registered claims check (`checks/claims.ts`): every claim the doer's delivery states,
    // checked against the code (verified-review-cycle 2.3) — keyed on the doer adapter's
    // `claimsOf`, on the facts its submit read; then a reviewer's findings' claims about the code:
    // owed where the finding rests on reading, and never kept on a blocking finding once the
    // verifier refuted them (verified-review-cycle 11.3).
    ...blockingFindings(
      claimsCheck,
      withCheckWaiver(claimsCheck.run({ contract, payload }, ctx), ctx),
    ),
  ];
  if (ledger.length === 0) {
    return reason === null ? null : refusalOf(reason, own);
  }
  const all = [...own, ...ledger];
  return refusalOf(gateReasonOf(all) ?? '', all);
}

/**
 * The level of the obligation a reviewer's finding names, read off the producers' lists it attests
 * (verified-review-cycle 4.5) — what the review protocol's rule reads to refuse a blocking finding
 * on a `non-blocking` item, or on a `judgement` item with no checkable `toHold`. Undefined for a
 * contract that attests no list.
 */
function findingLevelOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  ctx: TGateCtx,
): FindingLevelOf | undefined {
  const reviewer = contract.attestsObligations;
  if (reviewer === undefined) return undefined;
  const { producers } = reviewer.contextOf(ctx).attestation;
  return (finding) =>
    finding.obligationId === undefined
      ? null
      : obligationLevelOn(producers, finding.obligationId, finding.activityType);
}

/** A refusal's prose with its findings' codes and the obligations they name. */
export function refusalOf(reason: string, findings: readonly GateFinding[]): GateRefusal {
  const obligationIds = obligationIdsOf(findings);
  const items = findings.flatMap((finding) =>
    (finding.items ?? []).map((item) => ({ code: finding.code, item })),
  );
  return {
    reason,
    codes: codesOf(findings),
    ...(obligationIds.length > 0 && { obligationIds }),
    ...(items.length > 0 && { items }),
  };
}

// The contract's own findings, asked only once its gate refused; the generic code when it
// declares none, so every refusal carries at least one.
function ownFindings<TPayload, TGateCtx>(
  contract: JudgedContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
  reason: string,
): GateFinding[] {
  const findings = contract.gateFindings?.(payload, ctx) ?? [];
  return findings.length === 0 ? [{ code: GATE_REFUSED_CODE, reason }] : [...findings];
}

function codesOf(findings: readonly GateFinding[]): string[] {
  return uniqueCodes(findings.map((finding) => finding.code));
}

/**
 * The output a contract persists: its `toOutput`, with what the ledger stamps — SYSTEM-stamped,
 * never written by the model (7.2). A doer's output carries the list it answered
 * (`obligationLedger`), which every reviewer of it is shown verbatim and attests; a reviewer's
 * carries the digest of each producer list it attested (`attestedLedgers`).
 *
 * With the run's validation record (in-session-doer-validation 5.6), the output also carries its
 * summary (`validation`): per `must` the payload answers `holds`, the judge's latest call on that
 * very answer — a call made on an earlier answer is not trusted — and the ready turn's questions.
 * No record: no summary.
 *
 * An agent reviewer's output also carries its failed list (`failedList`,
 * obligation-list-review-and-scoped-revision 2.1): on a send-back, one entry per obligation it
 * disputed — a `non-blocking` one's dispute is a note and none (verified-review-cycle 4.5) — per
 * producer, with the reason, `toHold` and anchor of the blocking finding naming it,
 * the digest it attested and the producer delivery it reviewed (`run.deliveryRecordIds`); `[]`
 * on any other verdict. A person's verdict carries none — the gate reads a person's comments.
 *
 * A doer's revise (obligation-list-review-and-scoped-revision 3.4) carries the parts it changed
 * outside its failed list's bound, each with the entries it fixes, its reason and the obligations
 * citing it (`outOfBounds`) — shown to its reviewer, those obligations owed again; `[]` for a
 * revise that stayed inside. Absent: not a revise, or nothing bounded it.
 *
 * A doer's revise also carries the answers it delivered exactly as its base gave them, and that
 * base (`carriedAnswers: { from, obligations }`, obligation-list-review-and-scoped-revision 3.2) —
 * the answer item's schema takes no field of its own for it.
 *
 * A doer whose delivery states claims (verified-review-cycle 3.1) carries the verdict record beside
 * the validation summary (`claimVerdicts`): per claim, its standing verdict on that very claim from
 * the run's record, or `undeterminable` (`not_verified`) when the record holds none — every
 * delivered claim has one (`deliveredClaimVerdicts`). Absent: it states none, and every non-adopter.
 *
 * A reviewer that files claim challenges (verified-review-cycle 3.5) carries each with the answer
 * the verifier gave on its places (`claimChallenges`, `deliveredClaimChallenges`) — what a revise
 * of the producer reads back as the claim's verdict. Absent: it filed none, and every reviewer that
 * takes none.
 *
 * A reviewer that re-checks only what failed (`review-and-ship.recheckScope: failed`, 4.3) carries
 * the confirms it made earlier in its gate run and did not attest again: `carriedConfirms: [{
 * producer, obligationId, fromRecordId, round }]`. Absent: it carried none.
 */
export function outputOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx> & {
    toOutput(payload: TPayload, ctx: TGateCtx): StructuredOutput;
    activityType?: string;
    reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
    writesWorktree?: boolean;
    recordedCompletion?: import('../doer-reviewer/recorded-check-completion.js').RecordedCompletionCapability<TPayload>;
  },
  payload: TPayload,
  ctx: TGateCtx,
  validation?: ValidationRecord,
  run?: OutputRun,
): StructuredOutput {
  const output = contract.toOutput(payload, ctx);
  const doer = contract.answersObligations?.contextOf(ctx);
  const ledger = doer === undefined ? null : doerLedgerOf(doer.answers);
  const reviewing = contract.attestsObligations?.contextOf(ctx);
  const attested = Object.fromEntries(
    (reviewing?.attestation.producers ?? []).flatMap((producer) =>
      producer.ledger == null ? [] : [[producer.activityType, producer.ledger.digest] as const],
    ),
  );
  const ledgerFailed =
    reviewing === undefined || reviewing.submittedBy === 'person'
      ? null
      : failedListOf(
          contract,
          payload,
          reviewing,
          attested,
          run,
          findingTargetsOf(contract.reviewProtocol, payload, ctx),
          contract.reviewProtocol?.contextOf(ctx)?.owedRows,
        );
  const failed =
    ledgerFailed ??
    (reviewing === undefined &&
    contract.activityType !== undefined &&
    contract.reviewProtocol?.side === 'reviewer' &&
    contract.recordedCompletion !== undefined
      ? recordedCompletionFailedList(
          { ...contract, activityType: contract.activityType },
          payload,
          ctx,
        )
      : null);
  // A person's send-back attests nothing, but the gate's own send-back reasons (a functional area
  // finding) still stand against the work: they reach the doer beside the person's comments
  // (`failedListOfRound`). Absent: not a person's send-back, or the gate recorded none.
  const gateFailed =
    reviewing?.submittedBy === 'person' ? gateFailedListOf(contract, payload, reviewing, run) : [];
  const answering = contract.answersObligations;
  const outOfBounds = outOfBoundsOf(contract, payload, ctx);
  // The claims it states, each with its verdict (verified-review-cycle 3.1).
  const claims = claimsToCheckOf(contract, payload);
  // A revise's answers carried from its base unchanged, and that base (3.2).
  const carried = carriedAnswersOf(contract.answersObligations, payload, ctx);
  // The claims a reviewer challenged, each with the verifier's answer (verified-review-cycle 3.5).
  const challenges: readonly ClaimChallenge[] =
    contract.attestsObligations?.claimChallengesOf?.(payload) ?? [];
  // The confirms a reviewer carried from earlier rounds and did not attest again (4.3).
  const carriedConfirms =
    reviewing === undefined || contract.attestsObligations === undefined
      ? {}
      : carriedConfirmsField(
          reviewing.attestation.carried,
          contract.attestsObligations.attestationsOf(payload),
        );
  const stamps: LedgerStamps = {
    outOfBounds: outOfBounds ?? undefined,
    carried: carried ?? undefined,
    ledger: ledger ?? undefined,
    attested: Object.keys(attested).length > 0 ? attested : undefined,
    failed: failed ?? undefined,
    gateFailed: gateFailed.length > 0 ? gateFailed : undefined,
    carriedConfirms: carriedConfirms.carriedConfirms,
    // The escapes it recorded (verified-review-cycle 5.7): what a design correction hands the
    // producer (7.2).
    escapes: escapesOf(contract, payload, ctx, run, attested),
    claimVerdicts: claims.length > 0 ? deliveredClaimVerdicts(validation, claims) : undefined,
    claimChallenges:
      challenges.length > 0 ? deliveredClaimChallenges(validation, challenges) : undefined,
    validation: validationSummaryOf(answering, payload, ctx, validation),
  };
  return inDeliveryLayout(output)
    ? withLedgerParts(output, {
        ...stamps,
        // A doer's delivery keeps every check its level declares in full (plan-review-on-the-shared-
        // doer-reviewer-base 4.1): its gate's own, written by its contract; the engine's, here.
        checks: deliverySideOf(output) === 'doer' ? engineChecksOf(contract, payload, ctx) : [],
      })
    : withLedgerKeys(output, stamps);
}

/**
 * The full results of the checks the engine runs for a doer by its capabilities (`judgeGate`), as
 * its record keeps them: the obligation ledger where it answers a list, the claims where its
 * adapter states them — exactly the engine checks its level declares (`levels/checks.ts`,
 * `CHECKS_THE_ENGINE_RUNS`; held to it by `doer-reviewer-framework.spec.ts`). Run on the context
 * the payload was judged with, so the record says what the gate found.
 */
function engineChecksOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx> & {
    activityType?: string;
    reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
  },
  payload: TPayload,
  ctx: TGateCtx,
): RecordedCheck[] {
  const results: CheckResult<GateFinding>[] = [];
  if (contract.answersObligations !== undefined) {
    results.push(withCheckWaiver(obligationLedgerCheck.run({ contract, payload }, ctx), ctx));
  }
  const adapter = contract.reviewProtocol;
  if (adapter?.side === 'doer' && adapter.claimsOf !== undefined) {
    results.push(withCheckWaiver(claimsCheck.run({ contract, payload }, ctx), ctx));
  }
  const engine = [obligationLedgerCheck, claimsCheck];
  return recordedChecksOf(
    results,
    (id) => engine.find((check) => check.id === id),
    (finding) => (finding as GateFinding).code,
  );
}

// What the obligation step stamps on a delivery (`outputOf`), each absent when it has none.
interface LedgerStamps {
  outOfBounds: readonly object[] | undefined;
  carried: object | undefined;
  ledger: NonNullable<ReturnType<typeof doerLedgerOf>> | undefined;
  attested: Record<string, string> | undefined;
  failed: FailedEntry[] | undefined;
  gateFailed: FailedEntry[] | undefined;
  carriedConfirms: CarriedConfirm[] | undefined;
  escapes: FailedEntry[] | undefined;
  claimVerdicts: unknown[] | undefined;
  claimChallenges: unknown[] | undefined;
  validation: unknown;
}

// A delivery-layout record's stamps: the obligation step's and, on a doer's, the engine's checks.
interface LayoutStamps extends LedgerStamps {
  checks: readonly RecordedCheck[];
}

// The run's validation summary of the answers it delivers; undefined without a record.
function validationSummaryOf<TPayload, TGateCtx>(
  answering: LedgerCapable<TPayload, TGateCtx>['answersObligations'],
  payload: TPayload,
  ctx: TGateCtx,
  validation: ValidationRecord | undefined,
): unknown {
  if (validation === undefined) return undefined;
  return deliveredValidation(
    validation,
    answering === undefined ? [] : judgedAnswersOf(answering, payload, ctx),
  );
}

// A level's record: each stamp through the record's writer, under its part (plan-review-on-the-
// shared-doer-reviewer-base 2.6).
function withLedgerParts(output: StructuredOutput, stamps: LayoutStamps): StructuredOutput {
  return amendDelivery(output, {
    checks: stamps.checks.length === 0 ? undefined : stamps.checks,
    obligations: { ledger: stamps.ledger, outOfBounds: stamps.outOfBounds },
    carriedAnswers: stamps.carried,
    attestations: { attestedLedgers: stamps.attested, carriedConfirms: stamps.carriedConfirms },
    failedList: stamps.failed,
    gateFailedList: stamps.gateFailed,
    claims: stamps.claimVerdicts as object[] | undefined,
    // The design reviews' own parts: the escapes, the claims challenged with the verifier's answers.
    extensions: { escapes: stamps.escapes, claimChallenges: stamps.claimChallenges },
    run:
      stamps.validation === undefined
        ? undefined
        : { validation: stamps.validation as Record<string, unknown> },
  });
}

// A step output's flat keys, as the obligation step always stamped them.
function withLedgerKeys(output: StructuredOutput, stamps: LedgerStamps): StructuredOutput {
  const keyed: [string, unknown][] = [
    [OUT_OF_BOUNDS_KEY, stamps.outOfBounds],
    [CARRIED_ANSWERS_KEY, stamps.carried],
    ['obligationLedger', stamps.ledger],
    ['attestedLedgers', stamps.attested],
    [FAILED_LIST_KEY, stamps.failed],
    [GATE_FAILED_LIST_KEY, stamps.gateFailed],
    ['carriedConfirms', stamps.carriedConfirms],
    [ESCAPED_FINDINGS_KEY, stamps.escapes],
    [CLAIM_VERDICTS_OUTPUT_KEY, stamps.claimVerdicts],
    [CLAIM_CHALLENGES_OUTPUT_KEY, stamps.claimChallenges],
    [VALIDATION_OUTPUT_KEY, stamps.validation],
  ];
  return {
    ...output,
    ...Object.fromEntries(keyed.filter(([, value]) => value !== undefined)),
  };
}

// A reviewer's recorded escapes (verified-review-cycle 5.7, `escape-rule.ts`): undefined when it
// recorded none, or is a person.
function escapesOf<TPayload, TGateCtx>(
  contract: { activityType?: string; reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx> },
  payload: TPayload,
  ctx: TGateCtx,
  run: OutputRun | undefined,
  attested: Readonly<Record<string, string>>,
): FailedEntry[] | undefined {
  const entries = escapedEntriesOf(contract.reviewProtocol, payload, ctx, {
    reviewer: run?.activityType ?? contract.activityType ?? '',
    attested,
  });
  return entries.length === 0 ? undefined : entries;
}

// What the engine knows of the run beyond its gate context: its activity type (a contract may
// serve several — `code_review_l1` serves L2 and L3) and, per producer key, the producer delivery
// its gate's history holds (the review protocol's deliveries).
export interface OutputRun {
  findingReviewId?: string;
  activityType?: string;
  deliveryRecordIds?: Readonly<Record<string, string>>;
}

function pinnedHandoffRefusal<P, C>(contract: LedgerCapable<P, C>, payload: P, ctx: C) {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'reviewer') return null;
  const protocol = adapter.contextOf(ctx);
  if (protocol?.findingProtocol !== 2) return null;
  if (!protocol.findingReviewId) return 'A pinned reviewer needs its originating review record id.';
  return findingHandoffRefusal(contract, payload, ctx, {
    findingReviewId: protocol.findingReviewId,
  });
}

export function findingHandoffRefusal<P, C>(
  contract: LedgerCapable<P, C>,
  payload: P,
  ctx: C,
  run: OutputRun,
): string | null {
  const reviewer = contract.attestsObligations;
  if (run.findingReviewId === undefined || reviewer === undefined) return null;
  const context = reviewer.contextOf(ctx);
  if (context.submittedBy === 'person') return null;
  const adapter = contract.reviewProtocol;
  if (adapter?.side === 'reviewer' && adapter.findingTargets) {
    const invalid = decisionRefusal(
      adapter.closedRowsOf?.(payload) ?? [],
      adapter.contextOf(ctx)?.owedRows ?? [],
      adapter.findingsOf(payload),
    );
    if (invalid !== null) return invalid;
  }
  try {
    failedListOf(
      contract,
      payload,
      context,
      {},
      run,
      findingTargetsOf(contract.reviewProtocol, payload, ctx),
      contract.reviewProtocol?.contextOf(ctx)?.owedRows,
    );
    return null;
  } catch (error) {
    if (error instanceof FindingHandoffError) return error.message;
    throw error;
  }
}

function defectProducerOf(
  policy: VerdictPolicy,
  producers: readonly { activityType: string }[],
): { defectProducer?: string } {
  const type = policy.defects?.producer;
  if (type === undefined) return {};
  const keys = producers
    .map((producer) => producer.activityType)
    .filter((key) => priorOutputTypeOf(key) === type);
  return { defectProducer: keys.length === 1 ? (keys[0] ?? type) : type };
}

// A reviewer's own failed list: its disputes on a send-back, `[]` on any other verdict.
function failedListOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx> & { activityType?: string },
  payload: TPayload,
  context: ObligationGateContext,
  attested: Readonly<Record<string, string>>,
  run: OutputRun | undefined,
  // Each blocking finding's target part, by finding id (verified-review-cycle 5.2).
  targets: ReadonlyMap<string, string>,
  owedRows: import('../review-protocol/adapter.js').ReviewProtocolGateContext['owedRows'],
): FailedEntry[] {
  const reviewer = contract.attestsObligations;
  if (reviewer === undefined) return [];
  if (!reviewer.verdictPolicy.sendBack.includes(reviewer.verdictOf(payload))) {
    if (
      run?.findingReviewId !== undefined &&
      reviewer.findingsOf(payload).some((finding) => finding.blocking)
    )
      throw new FindingHandoffError('A verdict with blocking findings must send the work back.');
    return [];
  }
  const { producers } = context.attestation;
  return reviewerFailedEntries({
    reviewer: run?.activityType ?? contract.activityType ?? '',
    ...(run?.findingReviewId !== undefined && { findingReviewId: run.findingReviewId }),
    ...defectProducerOf(reviewer.verdictPolicy, producers),
    ...(owedRows !== undefined && { owedRows }),
    // A dispute of a `non-blocking` item is a note (verified-review-cycle 4.5): never on the list
    // the doer fixes.
    attestations: reviewer
      .attestationsOf(payload)
      .filter(
        (row) =>
          row.obligationId === undefined ||
          obligationLevelOn(producers, row.obligationId, row.activityType) !== 'non-blocking',
      ),
    findings: reviewer.findingsOf(payload).map((finding) => {
      const target = targets.get(finding.id);
      return target === undefined ? finding : { ...finding, target };
    }),
    producers: context.attestation.producers.map((producer) => ({
      producer: producer.activityType,
      digest: attested[producer.activityType] ?? null,
      obligationIds: (producer.ledger?.obligations ?? []).map((obligation) => obligation.id),
    })),
    ...(run?.deliveryRecordIds !== undefined && { deliveryRecordIds: run.deliveryRecordIds }),
    ...(context.sendBackReasons !== undefined && { sendBackReasons: context.sendBackReasons }),
    ...(context.completionReasons === undefined
      ? {}
      : { completionReasons: context.completionReasons }),
  });
}

// A person's send-back's entries for the gate's own send-back reasons alone: a person attests no
// obligation, so none of their rows is read; `[]` for an approval or when the gate recorded none.
function gateFailedListOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx> & { activityType?: string },
  payload: TPayload,
  context: ObligationGateContext,
  run: OutputRun | undefined,
): FailedEntry[] {
  const reviewer = contract.attestsObligations;
  const reasons = context.sendBackReasons ?? [];
  if (
    reviewer === undefined ||
    (reasons.length === 0 && (context.completionReasons?.length ?? 0) === 0)
  )
    return [];
  if (!reviewer.verdictPolicy.sendBack.includes(reviewer.verdictOf(payload))) return [];
  return reviewerFailedEntries({
    reviewer: run?.activityType ?? contract.activityType ?? '',
    attestations: [],
    findings: [],
    producers: [],
    ...(run?.deliveryRecordIds !== undefined && { deliveryRecordIds: run.deliveryRecordIds }),
    sendBackReasons: reasons,
    ...(context.completionReasons === undefined
      ? {}
      : { completionReasons: context.completionReasons }),
  });
}

/**
 * A reviewer's attestation rows with `documentId` filled from `obligationId` where it was left
 * out — the part before `#`. A lossless repair for a contract's `normalise`: the row names its
 * obligation, and the obligation names its document.
 */
export function withAttestedDocumentIds(submit: Record<string, unknown>): Record<string, unknown> {
  const rows = submit['upstreamConformance'];
  if (!Array.isArray(rows)) return submit;
  return {
    ...submit,
    upstreamConformance: rows.map((row: unknown) => {
      if (row === null || typeof row !== 'object') return row;
      const fields = row as Record<string, unknown>;
      const obligationId = fields['obligationId'];
      if (typeof obligationId !== 'string' || !obligationId.includes('#')) return row;
      const documentId = fields['documentId'];
      if (typeof documentId === 'string' && documentId !== '') return row;
      return { ...fields, documentId: obligationId.slice(0, obligationId.lastIndexOf('#')) };
    }),
  };
}
