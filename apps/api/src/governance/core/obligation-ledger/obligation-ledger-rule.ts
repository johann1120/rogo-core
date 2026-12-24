// The obligation-ledger rule (design-review-convergence 7.5, 7.6) — ONE pure, synchronous rule,
// every finding per denial, run by the submit gate for every contract that declares a ledger
// capability: a doer answers its list (`conformance-rule.ts`), a reviewer attests its producers'
// lists (`attestation-rule.ts`) and is held to a verdict that agrees with what it disputed:
//
//   a disputed `must` or `judgement`  → a send-back verdict (a `judgement` blocks only through a
//                                       finding with a checkable `toHold` — the review protocol's
//                                       rule refuses one without, verified-review-cycle 4.5)
//   a disputed `explain` (no must)    → the conditional verdict, a condition naming each one
//                                       (a send-back where the contract has no conditional)
//   a disputed `non-blocking`         → nothing: a note, which never constrains the verdict and
//                                       is owed no finding — a send-back on it alone is refused
//   nothing disputed                  → an approving verdict
//   an exempt verdict (defer, kill…)  → unconstrained
//
// and a finding its contract counts as blocking must name an obligation it disputed — a defect
// no obligation covers is no finding: dispute the obligation it fails, or drop it. The other way
// round too (obligation-list-review 1.2): on a send-back, every obligation it disputed has a
// blocking finding — joined by producer and obligation — that says what would make it hold
// (`toHold`) and where (its anchor). Both parts hold an AGENT's submission only:
// a person's verdict (`submittedBy: 'person'`) is theirs to make, and a person owes no
// attestation of every obligation either (a one-click verdict attests nothing) — what they do
// attest is checked like an agent's. Both apply only where there is
// a list to dispute: a reviewer shown no owed obligation is held to neither.
//
// Nothing here branches on an activity type, a verdict word or a contract: the contract adapts
// its payload (the capability's `findingsOf`, `verdictOf`, `verdictPolicy`), the rule reads only
// that. It imports nothing of change-requests; the submit gate maps its findings to its own.

import type {
  ClaimChallenge,
  CompletionReviewReason,
  DocumentConformance,
  Obligation,
  ObligationLedger,
  UpstreamConformance,
} from '@rogo/api-schemas';
import { levelBlockable, levelDisputeBlocks } from '@rogo/api-schemas';

import type {
  AttestationFinding,
  AttestationGateContext,
  AttestedObligation,
} from './attestation-rule.js';
import {
  attestationFindings,
  attestedObligations,
  owedAttestations,
  renderAttestationFinding,
} from './attestation-rule.js';
import type { CitableFile, CitablePath } from './citable.js';
import { citableFileOf } from './citable.js';
import type {
  DocumentConformanceFinding,
  DocumentConformanceGateContext,
} from './conformance-rule.js';
import {
  documentConformanceFindings,
  renderDocumentConformanceFinding,
} from './conformance-rule.js';
import { obligationLedgerFor } from './ledger.js';

// Who delivered the submission being judged. A person's verdict reaches the same contract
// through its own path (`reconcile/contract-finalize.ts`) and is exempt from 7.5 and 7.6.
export type SubmittedBy = 'agent' | 'person';

// A reviewer contract's verdict words, by what they do (7.5). A verdict in none of the lists is
// refused wherever the rule constrains the verdict.
export interface VerdictPolicy {
  // Let the work proceed as it is.
  approving: readonly string[];
  // Send the work back to its producer.
  sendBack: readonly string[];
  // Let it proceed on conditions — the answer to a disputed `explain`. Absent: none, and a
  // disputed `explain` sends the work back.
  conditional?: string;
  // Verdicts the rule does not constrain (a plan review's defer / hold / kill, the
  // split_required a code review stored before the size limit was removed may carry).
  exempt?: readonly string[];
  defects?: { producer: string };
}

// One finding of a review, as its contract adapts it (`findingsOf`).
export interface ReviewFindingRef {
  id: string;
  // Whether the contract counts it as blocking (a `must_fix`, a `blocking`, a `blocker`).
  blocking: boolean;
  obligationId?: string;
  // The producer whose list carries `obligationId`, where the reviewer named it. Needed only when
  // the id is on more than one list it attests (a code review attests the design's, the plan's
  // and the developer's): the dispute ↔ finding join is (activityType, obligationId).
  activityType?: string;
  // What would make the work hold.
  toHold?: string;
  // Where it points (`design#approach`, `P2.S1`, `src/a.ts:14`); null when nowhere. Absent: the
  // contract's findings carry no anchor (a final review's issue), and none is asked of them.
  anchor?: string | null;
  // The repository files it is about (`path` or `path:line`), where the contract's findings name
  // them (a final review's issue — final-review-sends-fixes-to-developer 1.2): each one bounds the
  // doer's fix. The rule reads none of it; the failed list does.
  files?: readonly string[];
  relevance?: { basis: 'obligation' | 'requirement' | 'regression' };
}

export function isDefectFinding(
  finding: Pick<ReviewFindingRef, 'blocking' | 'obligationId' | 'relevance'>,
): boolean {
  return (
    finding.blocking &&
    finding.obligationId === undefined &&
    (finding.relevance?.basis === 'requirement' || finding.relevance?.basis === 'regression')
  );
}

// A reason to send the work back that is no dispute of a producer's obligation
// (final-review-sends-fixes-to-developer 1.3): something the gate itself recorded against the work,
// such as the last commit's functional area findings. The contract builds them into its gate
// context; the rule only counts them. `obligationId` is the reason's own id
// (`functional-area:<rule>`), which a blocking finding about it names; `producer` is the doer that
// fixes it; `files` bound that fix.
export interface SendBackReason {
  obligationId: string;
  producer: string;
  reason: string;
  files: readonly string[];
}

// One condition of a conditional verdict, as its contract adapts it (`conditionsOf`).
export interface ConditionRef {
  id: string;
  obligationId?: string;
}

// What the rule judges against: the doer's documents and what its answers are checked with, the
// producers' lists a reviewer attests, and who is submitting.
export interface ObligationGateContext {
  completionReasons?: readonly CompletionReviewReason[];
  submittedBy: SubmittedBy;
  answers: DocumentConformanceGateContext;
  attestation: AttestationGateContext;
  // The gate's own reasons to send the work back (`SendBackReason`); absent or empty: none.
  sendBackReasons?: readonly SendBackReason[];
}

// The fields a doer's or a reviewer's gate context already carries — built once, before the run,
// by its `buildGateContext` (`documents`: the delivered profile, the worktree snapshot and the
// accepted decisions; `attestation`: `attestationContextFor`). A context without one has nothing
// on that side.
export interface LedgerGateFields {
  completionReasons?: readonly CompletionReviewReason[];
  documents?: DocumentConformanceGateContext;
  attestation?: AttestationGateContext;
  submittedBy?: SubmittedBy;
  sendBackReasons?: readonly SendBackReason[];
}

/** The rule's context, read off a contract's gate context. */
export function ledgerContextOf(ctx: LedgerGateFields): ObligationGateContext {
  return {
    ...(ctx.completionReasons === undefined ? {} : { completionReasons: ctx.completionReasons }),
    submittedBy: ctx.submittedBy ?? 'agent',
    answers: ctx.documents ?? { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: ctx.attestation ?? { producers: [], pathExists: null },
    ...(ctx.sendBackReasons !== undefined &&
      ctx.sendBackReasons.length > 0 && { sendBackReasons: ctx.sendBackReasons }),
  };
}

/** The doer's list: its delivered profile's obligations; null when it was delivered nothing. */
export function doerLedgerOf(answers: DocumentConformanceGateContext): ObligationLedger | null {
  if (answers.ledger !== undefined) return answers.ledger;
  return answers.profile === null ? null : obligationLedgerFor(answers.profile.entries);
}

export interface DoerSubmission {
  rows: readonly DocumentConformance[];
  // Files the submission itself brings into being — a developer's created files, the documents a
  // design or plan submit renders: a citation of one resolves, though the worktree snapshot was
  // taken before the run, and a `path#section` citation of one must name a section its content
  // has (`citable.ts`).
  citablePaths?: readonly CitablePath[];
}

export interface ReviewerSubmission {
  attestations: readonly UpstreamConformance[];
  findings: readonly ReviewFindingRef[];
  verdict: string;
  policy: VerdictPolicy;
  conditions?: readonly ConditionRef[];
  // Its claim challenges (verified-review-cycle 3.5), where its contract takes them — `[]` for
  // none filed. Absent: it cannot challenge, and the claim rules are not its.
  claimChallenges?: readonly ClaimChallenge[];
  defectsBlock?: boolean;
}

export interface ObligationLedgerRuleInput {
  context: ObligationGateContext;
  doer?: DoerSubmission;
  reviewer?: ReviewerSubmission;
}

export type VerdictFinding =
  | {
      rule: 'verdict_must_send_back';
      verdict: string;
      ids: string[];
      allowed: string[];
      // Those of `ids` that are `judgement` items; absent when every one is a `must`.
      judgementIds?: string[];
    }
  | { rule: 'verdict_needs_condition'; verdict: string; ids: string[]; allowed: string[] }
  | { rule: 'verdict_without_dispute'; verdict: string; allowed: string[]; defectsBlock?: true }
  | { rule: 'verdict_non_blocking_only'; verdict: string; ids: string[]; allowed: string[] }
  | { rule: 'condition_names_no_obligation'; ids: string[]; conditional: string }
  | { rule: 'verdict_with_open_defect'; verdict: string; findingIds: string[]; allowed: string[] }
  | { rule: 'blocking_finding_off_list'; findingIds: string[]; defectsBlock?: true }
  | { rule: 'blocking_finding_not_disputed'; findings: { id: string; obligationId: string }[] }
  | { rule: 'dispute_without_blocking_finding'; disputes: DisputeWithoutFinding[] };

// A disputed obligation on a send-back whose blocking finding is missing, or says neither what
// would make it hold nor where.
export interface DisputeWithoutFinding {
  activityType: string;
  obligationId: string;
  needs: 'finding' | 'to_hold' | 'anchor';
  // Whether its id is on more than one list attested — a finding naming it must name its
  // producer (`activityType`) to join.
  ambiguous: boolean;
}

export type ObligationLedgerFinding =
  | DocumentConformanceFinding
  | AttestationFinding
  | VerdictFinding;

/** Every finding of the ledger on one submission, doer half first; `[]` to allow. */
export function obligationLedgerRule(input: ObligationLedgerRuleInput): ObligationLedgerFinding[] {
  const doer =
    input.doer === undefined
      ? []
      : documentConformanceFindings(input.doer.rows, answersContext(input));
  return [...doer, ...reviewerFindings(input.reviewer, input.context)];
}

// The reviewer half: its attestations, then its verdict and blocking findings.
function reviewerFindings(
  reviewer: ReviewerSubmission | undefined,
  context: ObligationGateContext,
): ObligationLedgerFinding[] {
  if (reviewer === undefined) return [];
  const { policy, verdict } = reviewer;
  const approves = policy.approving.includes(verdict) || policy.conditional === verdict;
  return [
    ...attestationFindings(
      reviewer.attestations,
      context.attestation,
      approves,
      context.submittedBy === 'agent',
      reviewer.claimChallenges ?? null,
    ),
    ...verdictFindings(reviewer, context),
  ];
}

// The doer's context, with what its own submission makes citable (`withWrittenWork`).
function answersContext(input: ObligationLedgerRuleInput): DocumentConformanceGateContext {
  return withWrittenWork(input.context.answers, input.doer?.citablePaths ?? []);
}

/**
 * The doer's context with the files its own submission writes on it (`written`, the citation
 * reader's `WrittenFile`s, paths normalised): a lookup finds them before anything on disk
 * (`lookupAtGate`), so they resolve as existing whatever the snapshot or the listing says, and a
 * `#section` or a line of one is read off its own content. The worktree's own answers
 * (`pathExists`, `listing`) are left as they are. The submit gate puts them on once per submit
 * (`judgedGateContext`), so the rule and the output's stamp (`stampDocumentVerification`) read the
 * same context; a file the context already carries is not added again, so the rule's own call
 * then adds nothing. Nothing new to add: the context itself.
 */
export function withWrittenWork(
  answers: DocumentConformanceGateContext,
  citablePaths: readonly CitablePath[],
): DocumentConformanceGateContext {
  const carried = new Set((answers.written ?? []).map((file) => file.path));
  const added: CitableFile[] = [];
  for (const file of citablePaths.map((citable) => citableFileOf(citable))) {
    if (carried.has(file.path)) continue;
    carried.add(file.path);
    added.push(file);
  }
  if (added.length === 0) return answers;
  return { ...answers, written: [...(answers.written ?? []), ...added] };
}

// 7.5 and 7.6, for an agent's verdict that is not exempt, where there is a list to dispute.
function verdictFindings(
  reviewer: ReviewerSubmission,
  context: ObligationGateContext,
): VerdictFinding[] {
  if (context.submittedBy === 'person') return [];
  if (reviewer.policy.exempt?.includes(reviewer.verdict) === true) return [];
  if (owedAttestations(context.attestation).length === 0) return [];
  const attested = attestedObligations(reviewer.attestations, context.attestation).filter(
    (entry) => entry.row.assessment === 'disputed',
  );
  const disputed = attested.map((entry) => entry.obligation);
  const reasons = context.sendBackReasons ?? [];
  return [
    verdictRule(reviewer, disputed, reasons, (context.completionReasons?.length ?? 0) > 0),
    conditionRule(reviewer, disputed),
    offListRule(reviewer),
    notDisputedRule(reviewer, attested, reasons),
    disputeFindingRule(reviewer, attested, context.attestation),
  ].filter((finding): finding is VerdictFinding => finding !== null);
}

function verdictRule(
  reviewer: ReviewerSubmission,
  disputed: readonly Obligation[],
  reasons: readonly SendBackReason[],
  completionReason: boolean,
): VerdictFinding | null {
  const { policy, verdict } = reviewer;
  const blocking = disputed.filter((obligation) => levelDisputeBlocks(obligation.level));
  if (blocking.length > 0) {
    const judgementIds = blocking
      .filter((obligation) => obligation.level === 'judgement')
      .map((obligation) => obligation.id);
    return policy.sendBack.includes(verdict)
      ? null
      : {
          rule: 'verdict_must_send_back',
          verdict,
          ids: blocking.map((obligation) => obligation.id),
          allowed: [...policy.sendBack],
          ...(judgementIds.length > 0 && { judgementIds }),
        };
  }
  const defects = defectsOf(reviewer);
  if (defects.length > 0) return openDefectRule(reviewer, defects);
  const explains = disputed
    .filter((obligation) => obligation.level === 'explain')
    .map((obligation) => obligation.id);
  if (explains.length > 0) {
    const allowed = policy.conditional === undefined ? [...policy.sendBack] : [policy.conditional];
    return allowed.includes(verdict)
      ? null
      : { rule: 'verdict_needs_condition', verdict, ids: explains, allowed };
  }
  // Nothing disputed that blocks: the work proceeds — or goes back on a reason the gate itself
  // recorded (`sendBackReasons`), which needs no dispute. A disputed `non-blocking` is a note: it
  // never sends the work back on its own.
  const allowed =
    reasons.length > 0 || completionReason
      ? [...policy.approving, ...policy.sendBack]
      : [...policy.approving];
  if (allowed.includes(verdict)) return null;
  const notes = disputed
    .filter((obligation) => !levelBlockable(obligation.level))
    .map((obligation) => obligation.id);
  return notes.length > 0
    ? { rule: 'verdict_non_blocking_only', verdict, ids: notes, allowed }
    : {
        rule: 'verdict_without_dispute',
        verdict,
        allowed,
        ...(reviewer.defectsBlock === true && { defectsBlock: true as const }),
      };
}

function openDefectRule(
  reviewer: ReviewerSubmission,
  defects: readonly ReviewFindingRef[],
): VerdictFinding | null {
  const { policy, verdict } = reviewer;
  return policy.sendBack.includes(verdict)
    ? null
    : {
        rule: 'verdict_with_open_defect',
        verdict,
        findingIds: defects.map((finding) => finding.id),
        allowed: [...policy.sendBack],
      };
}

// A conditional verdict on a disputed `explain` names it on a condition — where the contract's
// conditions can name one.
function conditionRule(
  reviewer: ReviewerSubmission,
  disputed: readonly Obligation[],
): VerdictFinding | null {
  const { conditional } = reviewer.policy;
  if (conditional === undefined || reviewer.verdict !== conditional) return null;
  if (reviewer.conditions === undefined) return null;
  if (disputed.some((obligation) => levelDisputeBlocks(obligation.level))) return null;
  const named = new Set(reviewer.conditions.map((condition) => condition.obligationId));
  const ids = disputed
    .filter((obligation) => obligation.level === 'explain' && !named.has(obligation.id))
    .map((obligation) => obligation.id);
  return ids.length > 0 ? { rule: 'condition_names_no_obligation', ids, conditional } : null;
}

// A blocking finding names an obligation …
function offListRule(reviewer: ReviewerSubmission): VerdictFinding | null {
  const defects = new Set(defectsOf(reviewer).map((finding) => finding.id));
  const ids = reviewer.findings
    .filter(
      (finding) =>
        finding.blocking && finding.obligationId === undefined && !defects.has(finding.id),
    )
    .map((finding) => finding.id);
  if (ids.length === 0) return null;
  return {
    rule: 'blocking_finding_off_list',
    findingIds: ids,
    ...(reviewer.defectsBlock === true && { defectsBlock: true as const }),
  };
}

function defectsOf(reviewer: ReviewerSubmission): ReviewFindingRef[] {
  return reviewer.defectsBlock === true
    ? reviewer.findings.filter((finding) => isDefectFinding(finding))
    : [];
}

// … that this reviewer disputed — of the producer it names, when it names one — or that is one of
// the gate's own send-back reasons.
function notDisputedRule(
  reviewer: ReviewerSubmission,
  disputed: readonly AttestedObligation[],
  reasons: readonly SendBackReason[],
): VerdictFinding | null {
  const findings = reviewer.findings.flatMap((finding) =>
    finding.blocking &&
    finding.obligationId !== undefined &&
    !reasons.some((reason) => reason.obligationId === finding.obligationId) &&
    !disputed.some(
      (entry) =>
        entry.obligation.id === finding.obligationId &&
        (finding.activityType === undefined || finding.activityType === entry.activityType),
    )
      ? [{ id: finding.id, obligationId: finding.obligationId }]
      : [],
  );
  return findings.length > 0 ? { rule: 'blocking_finding_not_disputed', findings } : null;
}

// And the other way round (obligation-list-review 1.2): on a send-back, each obligation disputed
// has a blocking finding naming it — joined by (activityType, obligationId); a finding that names
// no producer joins where its id is on one list only — with `toHold`, and an anchor where the
// contract's findings carry one. That finding is what the next doer is given to fix. A disputed
// `non-blocking` is a note, owed no finding (verified-review-cycle 4.5).
function disputeFindingRule(
  reviewer: ReviewerSubmission,
  disputed: readonly AttestedObligation[],
  attestation: AttestationGateContext,
): VerdictFinding | null {
  if (!reviewer.policy.sendBack.includes(reviewer.verdict)) return null;
  const lists = listsByObligation(attestation);
  const blockable = disputed.filter((entry) => levelBlockable(entry.obligation.level));
  const disputes = blockable.flatMap((entry): DisputeWithoutFinding[] => {
    const ambiguous = (lists.get(entry.obligation.id) ?? 0) > 1;
    const joined = reviewer.findings.filter(
      (finding) =>
        finding.blocking &&
        finding.obligationId === entry.obligation.id &&
        (finding.activityType === undefined
          ? !ambiguous
          : finding.activityType === entry.activityType),
    );
    const needs = findingNeeds(joined);
    return needs === null
      ? []
      : [{ activityType: entry.activityType, obligationId: entry.obligation.id, needs, ambiguous }];
  });
  return disputes.length > 0 ? { rule: 'dispute_without_blocking_finding', disputes } : null;
}

// What the best of a dispute's joined findings still lacks; null when one has it all.
function findingNeeds(joined: readonly ReviewFindingRef[]): DisputeWithoutFinding['needs'] | null {
  if (joined.length === 0) return 'finding';
  const held = joined.filter((finding) => !blank(finding.toHold));
  if (held.length === 0) return 'to_hold';
  return held.some((finding) => finding.anchor === undefined || !blank(finding.anchor))
    ? null
    : 'anchor';
}

// How many producers' lists carry each obligation id.
function listsByObligation(attestation: AttestationGateContext): Map<string, number> {
  const counts = new Map<string, number>();
  for (const producer of attestation.producers) {
    const ids = new Set((producer.ledger?.obligations ?? []).map((obligation) => obligation.id));
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function blank(value: string | null | undefined): boolean {
  return value == null || value.trim() === '';
}

function disputeLine(entry: DisputeWithoutFinding): string {
  const what = `\`${entry.obligationId}\` (${entry.activityType})`;
  switch (entry.needs) {
    case 'finding': {
      return entry.ambiguous
        ? `${what} has no blocking finding — its id is on more than one list, so the finding names activityType \`${entry.activityType}\` too`
        : `${what} has no blocking finding`;
    }
    case 'to_hold': {
      return `${what}: its finding has no toHold`;
    }
    case 'anchor': {
      return `${what}: its finding points nowhere — anchor it on the part that fails it (a failure of the whole on the first part it affects)`;
    }
  }
}

function quoted(values: readonly string[]): string {
  return values.map((value) => `\`${value}\``).join(', ') || '(none)';
}

// The corrective deny voice — one renderer for the whole ledger.
export function renderObligationLedgerFinding(finding: ObligationLedgerFinding): string {
  switch (finding.rule) {
    case 'verdict_must_send_back': {
      if (finding.judgementIds !== undefined && finding.judgementIds.length > 0) {
        return `You disputed must or judgement obligation(s) ${finding.ids.join(', ')}, so the work goes back: the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. Or withdraw the dispute if the obligation holds — a judgement item (${finding.judgementIds.join(', ')}) blocks only when your finding's toHold names what a later check tests — then re-submit.`;
      }
      return `You disputed must obligation(s) ${finding.ids.join(', ')}, so the work goes back: the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. Or withdraw the dispute if the obligation holds, then re-submit.`;
    }
    case 'verdict_needs_condition': {
      return `You disputed explain obligation(s) ${finding.ids.join(', ')} and no must obligation, so the verdict is ${quoted(finding.allowed)}, not \`${finding.verdict}\`. Or withdraw the dispute, then re-submit.`;
    }
    case 'verdict_without_dispute': {
      if (finding.defectsBlock === true)
        return `You disputed no obligation and reported no blocking defect, so the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. To send the work back, dispute — with a reason — the obligation it fails, or file a blocking finding for a defect in this change with its relevance (basis \`requirement\` or \`regression\`) and evidence. Then re-submit.`;
      return `You disputed no obligation, so the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. To send the work back, dispute — with a reason — the obligation it fails; a concern no obligation covers is dropped. Then re-submit.`;
    }
    case 'verdict_non_blocking_only': {
      return `You disputed only non-blocking obligation(s) ${finding.ids.join(', ')}. A non-blocking item never sends the work back: your dispute stays on the record as a note, and the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. Then re-submit.`;
    }
    case 'condition_names_no_obligation': {
      return `Your \`${finding.conditional}\` verdict disputes explain obligation(s) ${finding.ids.join(', ')}, but no condition names them. Give each one a condition with its obligationId, then re-submit.`;
    }
    case 'verdict_with_open_defect': {
      return `Blocking finding(s) ${finding.findingIds.join(', ')} report a defect in this change, so the work goes back: the verdict is one of ${quoted(finding.allowed)}, not \`${finding.verdict}\`. Or lower the finding's severity if the defect does not block, then re-submit.`;
    }
    case 'blocking_finding_off_list': {
      if (finding.defectsBlock === true)
        return `Blocking finding(s) ${finding.findingIds.join(', ')} name no obligation and no basis. A blocking finding either names the obligation it fails (obligationId, disputed in upstreamConformance) or, for a defect in this change that no obligation describes, states its relevance with basis \`requirement\` or \`regression\` and its own evidence. Add one of the two, or lower its severity, then re-submit.`;
      return `Blocking finding(s) ${finding.findingIds.join(', ')} name no obligation. A blocking finding names the obligation it fails (obligationId) and you dispute that obligation in upstreamConformance; a defect no obligation on the list covers is dropped. Name the obligation it fails, or drop the finding, then re-submit.`;
    }
    case 'blocking_finding_not_disputed': {
      const pairs = finding.findings.map((entry) => `${entry.id} → ${entry.obligationId}`);
      return `Blocking finding(s) ${pairs.join(', ')} name obligations you did not dispute. Dispute the obligation in upstreamConformance with your reason, or drop the finding, then re-submit.`;
    }
    case 'dispute_without_blocking_finding': {
      const lines = finding.disputes.map((entry) => disputeLine(entry)).join('; ');
      return `You send the work back on disputed obligation(s) without the finding the next doer fixes: ${lines}. Each disputed obligation has a blocking finding naming it (obligationId), saying what would make it hold (toHold) and where (its anchor). Add them, or withdraw the dispute if the obligation holds, then re-submit.`;
    }
    default: {
      return isConformanceFinding(finding)
        ? renderDocumentConformanceFinding(finding)
        : renderAttestationFinding(finding);
    }
  }
}

function isConformanceFinding(
  finding: DocumentConformanceFinding | AttestationFinding,
): finding is DocumentConformanceFinding {
  return !finding.rule.startsWith('attestation_');
}
