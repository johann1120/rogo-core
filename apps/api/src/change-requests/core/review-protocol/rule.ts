import { decisionRefusal } from './finding-decisions.js';
// The review protocol's rule (design-review-convergence 8.3) — ONE pure, synchronous rule, every
// finding per denial, appended by capability (`reviewProtocol`) at the same point as the
// obligation ledger's (`structured-contract/obligations.ts` `judgeGate`). It reads only what the
// contract's adapter gives it; nothing here branches on an activity type.
//
//   reviewer  a blocking finding says what would make it hold (`toHold`), is not low-confidence
//             and is not out of scope (that is a follow-up); it blocks only on what can block
//             (verified-review-cycle 4.5): a determinable rule that fails (a `must`, an
//             `explain` where the verdict has no condition), or a `judgement` item, its `toHold`
//             naming in backticks what a later check tests (`checkableToHold`) — never on a
//             `non-blocking` item, whose dispute is a note; and a review is attestations,
//             disputes and a verdict (obligation-list-review 1.2) — it asks no question (a
//             `question` comment, a `questions[]` entry) and suggests nothing in scope (a
//             `suggestion` comment is refused unless `outOfScope: true`, which files a follow-up);
//             and where its findings are bound to parts (verified-review-cycle 5.2, the adapter's
//             `findingTargets`, given the delivery it reviews), a blocking finding targets exactly
//             one part or claim of that delivery — its `target`, else its anchor
//             (`finding-target.ts`); and from round 2 on, a reviewer whose adapter takes
//             `closedRows` answers every finding of its last verdict that reached the doer
//             (verified-review-cycle 5.5, `closed-rows.ts`): one row per owed finding, no id
//             that is not owed, `closed` only with the places that show it
//
// A doer owes the protocol nothing since the review threads went
// (obligation-list-review-and-scoped-revision 5.4): what failed reaches it as the failed list, and
// its revise is judged by the scope rule (`revise-scope-rule.ts`). A person is exempt
// (`submittedBy: 'person'`): their verdict is theirs to make. That nothing blocks unless it names a
// disputed obligation is the ledger rule's (7.4), not repeated; so is what a dispute of each level
// does to the verdict. Here only the level of what a blocking finding names is read — told by the
// gate (`levelOf`, off the lists the reviewer attests); without it, no level rule runs.

import type { ClosedRow, ObligationLevel, ReviewQuestion } from '@rogo/api-schemas';
import { levelBlockable } from '@rogo/api-schemas';
import { andMore } from '@rogo/api-schemas/primitives';

import { checkableToHold } from '../../../governance/core/obligation-ledger/to-hold.js';

import type {
  ReviewedDelivery,
  ReviewProtocolAdapter,
  ReviewProtocolGateContext,
} from './adapter.js';
import { deliveredPartsOf } from './checkpoint.js';
import type { OwedClosedRow } from './closed-rows.js';
import { owedRowFor } from './closed-rows.js';
import type { ProtocolFinding } from './deliveries.js';
import { boundDeliveryOf, findingTargetOf } from './finding-target.js';

// The level of the obligation a finding names, on the lists this reviewer attests; null where no
// list carries it (or the lists disagree and it names no producer).
export type FindingLevelOf = (
  finding: Pick<ProtocolFinding, 'obligationId' | 'activityType'>,
) => ObligationLevel | null;

export interface ReviewProtocolRuleInput {
  context: ReviewProtocolGateContext;
  reviewer?: {
    findings: readonly ProtocolFinding[];
    // Its `questions[]` (the adapter's `questionsOf`). Absent: none.
    questions?: readonly ReviewQuestion[];
    // The level of what each finding names (verified-review-cycle 4.5). Absent: no list to read
    // it from, and no level rule runs.
    levelOf?: FindingLevelOf;
    // The doer delivery its findings are bound to (verified-review-cycle 5.2,
    // `boundDeliveryOf`): each blocking finding targets one of its parts. Absent: no target rule.
    reviewed?: ReviewedDelivery;
    // Its `closedRows` (verified-review-cycle 5.5), where its adapter takes them. Absent: the
    // adapter takes none, and no closed-row rule runs.
    closedRows?: readonly ClosedRow[];
  };
}

// An owed finding the submit left without a row.
export interface ClosedRowMissing {
  id: string;
  obligationId: string | null;
  target: string | null;
}

// A blocking finding and the obligation it names.
export interface FindingOnObligation {
  id: string;
  obligationId: string;
}

// A blocking finding whose anchor names no single part (`parts`: what it names, maybe none).
export interface FindingWithoutTarget {
  id: string;
  anchor: string | null;
  parts: string[];
}

// A blocking finding whose `target` names no part of the reviewed work, or several (`parts`).
export interface FindingTargetUnknown {
  id: string;
  target: string;
  parts: string[];
}

export type ReviewProtocolFinding =
  | { rule: 'finding_decision_invalid'; reason: string }
  | { rule: 'blocking_finding_without_to_hold'; findingIds: string[] }
  // `known`: every part the reviewed work has, which the refusal lists (model-step-tools 2.6).
  | { rule: 'blocking_finding_without_target'; findings: FindingWithoutTarget[]; known: string[] }
  | { rule: 'blocking_finding_target_unknown'; findings: FindingTargetUnknown[]; known: string[] }
  | { rule: 'blocking_finding_on_non_blocking'; findings: FindingOnObligation[] }
  | { rule: 'blocking_finding_judgement_unchecked'; findings: FindingOnObligation[] }
  | { rule: 'blocking_finding_low_confidence'; findingIds: string[] }
  | { rule: 'blocking_finding_out_of_scope'; findingIds: string[] }
  | { rule: 'review_comment_question'; findingIds: string[] }
  | { rule: 'review_comment_suggestion_in_scope'; findingIds: string[] }
  | { rule: 'review_questions_asked'; ids: string[] }
  | { rule: 'closed_row_missing'; rows: ClosedRowMissing[] }
  | { rule: 'closed_row_unknown'; ids: string[]; owed: string[] }
  | { rule: 'closed_row_without_evidence'; ids: string[] };

/** Every finding of the protocol on one submission; `[]` to allow. */
export function reviewProtocolRule(input: ReviewProtocolRuleInput): ReviewProtocolFinding[] {
  if (input.context.submittedBy === 'person' || input.reviewer === undefined) return [];
  return [
    ...blockingFindings(input.reviewer.findings),
    ...levelFindings(input.reviewer.findings, input.reviewer.levelOf),
    ...targetFindings(input.reviewer.findings, input.reviewer.reviewed),
    ...askFindings(input.reviewer),
    ...decisionFindings(input.context, input.reviewer),
  ];
}

function decisionFindings(
  context: ReviewProtocolGateContext,
  reviewer: NonNullable<ReviewProtocolRuleInput['reviewer']>,
): ReviewProtocolFinding[] {
  if (context.findingProtocol !== 2)
    return closedRowFindings(reviewer.closedRows, context.owedRows);
  const reason = decisionRefusal(
    reviewer.closedRows ?? [],
    context.owedRows ?? [],
    reviewer.findings,
  );
  return reason === null ? [] : [{ rule: 'finding_decision_invalid', reason }];
}

// The closed rows (verified-review-cycle 5.5): where rows can be owed (round 2 on, a reviewer that
// judged before), every owed finding has a row, every row names an owed finding, and a `closed`
// row names the places that show it. A row answering an owed finding twice counts once — the
// first; a later one is refused as unknown only when it names nothing owed.
function closedRowFindings(
  rows: readonly ClosedRow[] | undefined,
  owed: readonly OwedClosedRow[] | undefined,
): ReviewProtocolFinding[] {
  if (rows === undefined || owed === undefined) return [];
  const answered = new Set<string>();
  const unknown: string[] = [];
  const bare: string[] = [];
  for (const row of rows) {
    const named = owedRowFor(row.id, owed);
    if (named === undefined) {
      unknown.push(row.id);
      continue;
    }
    answered.add(named.id);
    if (row.status === 'closed' && row.evidence.every((place) => place.trim() === '')) {
      bare.push(named.id);
    }
  }
  const missing = owed
    .filter((row) => !answered.has(row.id))
    .map((row) => ({ id: row.id, obligationId: row.obligationId, target: row.target }));
  return [
    ...(missing.length > 0 ? [{ rule: 'closed_row_missing' as const, rows: missing }] : []),
    ...(unknown.length > 0
      ? [{ rule: 'closed_row_unknown' as const, ids: unknown, owed: owed.map((row) => row.id) }]
      : []),
    ...(bare.length > 0 ? [{ rule: 'closed_row_without_evidence' as const, ids: bare }] : []),
  ];
}

// What a blocking finding is about (verified-review-cycle 5.2): one part or claim of the delivery
// it reviews — its `target`, else its anchor (`finding-target.ts`).
function targetFindings(
  findings: readonly ProtocolFinding[],
  reviewed: ReviewedDelivery | undefined,
): ReviewProtocolFinding[] {
  if (reviewed === undefined) return [];
  const missing: FindingWithoutTarget[] = [];
  const unknown: FindingTargetUnknown[] = [];
  for (const finding of findings) {
    if (!finding.blocking) continue;
    const outcome = findingTargetOf(finding, reviewed);
    if ('missing' in outcome) {
      missing.push({ id: finding.id, anchor: outcome.anchor, parts: outcome.parts });
    } else if ('unknown' in outcome) {
      unknown.push({ id: finding.id, target: outcome.target, parts: outcome.parts });
    }
  }
  if (missing.length === 0 && unknown.length === 0) return [];
  // The parts the refusal names as the ones a target may be (model-step-tools 2.6).
  const known = deliveredPartsOf(reviewed.adapter, reviewed.payload).parts.map((p) => p.part);
  return [
    ...(missing.length > 0
      ? [{ rule: 'blocking_finding_without_target' as const, findings: missing, known }]
      : []),
    ...(unknown.length > 0
      ? [{ rule: 'blocking_finding_target_unknown' as const, findings: unknown, known }]
      : []),
  ];
}

// What a blocking finding may block on (verified-review-cycle 4.5): not a `non-blocking` item (or
// a guideline) — its dispute is a note; and a `judgement` item only with a `toHold` a later check
// can test. A blank `toHold` is `blocking_finding_without_to_hold`'s, not repeated here.
function levelFindings(
  findings: readonly ProtocolFinding[],
  levelOf: FindingLevelOf | undefined,
): ReviewProtocolFinding[] {
  if (levelOf === undefined) return [];
  const notes: FindingOnObligation[] = [];
  const unchecked: FindingOnObligation[] = [];
  for (const finding of findings) {
    if (!finding.blocking || finding.obligationId === undefined) continue;
    const level = levelOf(finding);
    if (level === null) continue;
    const named = { id: finding.id, obligationId: finding.obligationId };
    if (!levelBlockable(level)) notes.push(named);
    else if (level === 'judgement' && !blank(finding.toHold) && !checkableToHold(finding.toHold)) {
      unchecked.push(named);
    }
  }
  return [
    ...(notes.length > 0
      ? [{ rule: 'blocking_finding_on_non_blocking' as const, findings: notes }]
      : []),
    ...(unchecked.length > 0
      ? [{ rule: 'blocking_finding_judgement_unchecked' as const, findings: unchecked }]
      : []),
  ];
}

// A review is attestations, disputes and a verdict (obligation-list-review 1.2): it asks nothing,
// and its one non-blocking comment is a concern outside this change. A contract whose findings
// carry no kind (a code review's severities, a final review's) has only its questions judged.
function askFindings(
  reviewer: NonNullable<ReviewProtocolRuleInput['reviewer']>,
): ReviewProtocolFinding[] {
  const questions = reviewer.findings
    .filter((finding) => finding.kind === 'question')
    .map((finding) => finding.id);
  const suggestions = reviewer.findings
    .filter((finding) => finding.kind === 'suggestion' && finding.outOfScope !== true)
    .map((finding) => finding.id);
  const asked = (reviewer.questions ?? []).map((question) => question.id);
  return [
    ...(questions.length > 0
      ? [{ rule: 'review_comment_question' as const, findingIds: questions }]
      : []),
    ...(suggestions.length > 0
      ? [{ rule: 'review_comment_suggestion_in_scope' as const, findingIds: suggestions }]
      : []),
    ...(asked.length > 0 ? [{ rule: 'review_questions_asked' as const, ids: asked }] : []),
  ];
}

// The finding rules hold at every gate, a single cycle's too.
function blockingFindings(findings: readonly ProtocolFinding[]): ReviewProtocolFinding[] {
  const blocking = findings.filter((finding) => finding.blocking);
  const noHold = blocking.filter((finding) => blank(finding.toHold)).map((finding) => finding.id);
  const low = blocking
    .filter((finding) => finding.confidence === 'low')
    .map((finding) => finding.id);
  const outside = blocking
    .filter((finding) => finding.outOfScope === true)
    .map((finding) => finding.id);
  return [
    ...(noHold.length > 0
      ? [{ rule: 'blocking_finding_without_to_hold' as const, findingIds: noHold }]
      : []),
    ...(low.length > 0
      ? [{ rule: 'blocking_finding_low_confidence' as const, findingIds: low }]
      : []),
    ...(outside.length > 0
      ? [{ rule: 'blocking_finding_out_of_scope' as const, findingIds: outside }]
      : []),
  ];
}

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

function missingRow(row: ClosedRowMissing): string {
  const about = row.obligationId === null ? 'a defect in this change' : `\`${row.obligationId}\``;
  return row.target === null
    ? `\`${row.id}\` (${about})`
    : `\`${row.id}\` (${about} on \`${row.target}\`)`;
}

function idList(ids: readonly string[]): string {
  return andMore(
    ids.map((id) => `\`${id}\``),
    PARTS_SHOWN,
  ).join(', ');
}

function pairs(findings: readonly FindingOnObligation[]): string {
  return findings.map((entry) => `${entry.id} → ${entry.obligationId}`).join(', ');
}

// How many candidate parts a refusal shows.
const PARTS_SHOWN = 12;

function partsList(parts: readonly string[]): string {
  return andMore(
    parts.map((part) => `\`${part}\``),
    PARTS_SHOWN,
  ).join(', ');
}

function withoutTarget(entry: FindingWithoutTarget): string {
  if (entry.anchor === null) return `${entry.id} (no anchor)`;
  return entry.parts.length === 0
    ? `${entry.id} (\`${entry.anchor}\` names no part of the work)`
    : `${entry.id} (\`${entry.anchor}\` names ${partsList(entry.parts)})`;
}

// The parts a target may name, each in backticks, the first forty and how many more.
const KNOWN_PARTS_LISTED = 40;
function knownParts(known: readonly string[]): string {
  if (known.length === 0) return 'the parts the work names';
  return andMore(
    known.map((part) => `\`${part}\``),
    KNOWN_PARTS_LISTED,
  ).join(', ');
}

function unknownTarget(entry: FindingTargetUnknown): string {
  return entry.parts.length === 0
    ? `${entry.id} (\`${entry.target}\` names no part of the work)`
    : `${entry.id} (\`${entry.target}\` names ${partsList(entry.parts)})`;
}

export function renderReviewProtocolFinding(finding: ReviewProtocolFinding): string {
  switch (finding.rule) {
    case 'blocking_finding_without_to_hold': {
      return `Blocking finding(s) ${finding.findingIds.join(', ')} do not say what would make the work hold. Fill toHold on each — the change, test or evidence that settles it. If you cannot say, the obligation is not shown to fail: drop the finding and its dispute. Then re-submit.`;
    }
    case 'blocking_finding_without_target': {
      return `Blocking finding(s) ${finding.findings.map((entry) => withoutTarget(entry)).join('; ')} do not name the one part of the work they are about. Set target on each to exactly one part, as the work names its parts — one of ${knownParts(finding.known)}, a claim as \`claim <id>\`. A concern about several parts is a finding per part; an omission targets the part that must change to hold it. Then re-submit.`;
    }
    case 'blocking_finding_target_unknown': {
      return `Blocking finding(s) ${finding.findings.map((entry) => unknownTarget(entry)).join('; ')} target no single part of the work you reviewed. A target names exactly one part, as the work names its parts — one of ${knownParts(finding.known)}, a claim as \`claim <id>\` — never a part the work does not have. Name one, or split the finding, then re-submit.`;
    }
    case 'blocking_finding_on_non_blocking': {
      return `Blocking finding(s) ${pairs(finding.findings)} name non-blocking obligations. A non-blocking item never sends the work back: keep the dispute in upstreamConformance as a note with your reason, and drop the finding — or make it a suggestion with outOfScope: true if it is a concern outside this change. Then re-submit.`;
    }
    case 'blocking_finding_judgement_unchecked': {
      return `Blocking finding(s) ${pairs(finding.findings)} name judgement obligations, and their toHold names nothing a later check can test. A judgement item blocks only through a toHold that names, in backticks, what will be checked — the spec that keeps it (\`path/to/x.spec.ts\`), the file that must exist or change (\`path/to/file.ts\`), or a claim (\`claim:<id>\`) — as its \`To hold:\` line asks. If you cannot name one, the item is not shown to fail: confirm it with your reason and drop the finding. Then re-submit.`;
    }
    case 'blocking_finding_low_confidence': {
      return `Blocking finding(s) ${finding.findingIds.join(', ')} are low-confidence. A concern you are not sure of never blocks: check the work until you are sure, then dispute the obligation it fails with your evidence, or drop it. Then re-submit.`;
    }
    case 'blocking_finding_out_of_scope': {
      return `Finding(s) ${finding.findingIds.join(', ')} are out of scope and blocking. Out of scope never blocks — Rogo files it on the follow-up list. Make it non-blocking, or drop outOfScope if it is this change's, then re-submit.`;
    }
    case 'review_comment_question': {
      return `Comment(s) ${finding.findingIds.join(', ')} are questions. A review asks nothing: what you would ask, check in the work yourself — then dispute the obligation it fails, or drop it. Then re-submit.`;
    }
    case 'review_comment_suggestion_in_scope': {
      return `Comment(s) ${finding.findingIds.join(', ')} are suggestions about this change. A review suggests nothing in scope: dispute the obligation it fails (a must_fix naming it), or drop it. A concern outside this change stays a suggestion with outOfScope: true — Rogo files it on the follow-up list. Then re-submit.`;
    }
    case 'review_questions_asked': {
      return `questions (${finding.ids.join(', ')}) are not part of a review. Leave questions out: what you would ask, check in the work yourself — then dispute the obligation it fails, or drop it. Then re-submit.`;
    }
    case 'finding_decision_invalid': {
      return finding.reason;
    }
    case 'closed_row_missing': {
      return `closedRows has no row for finding(s) ${finding.rows.map((row) => missingRow(row)).join('; ')} of your last verdict. Answer every finding listed under "Findings to answer", by its id: closed, with the places that show the revised work now holds what its toHold asked — or not_closed, keeping its dispute. Then re-submit.`;
    }
    case 'closed_row_unknown': {
      return finding.owed.length === 0
        ? `closedRows names ${idList(finding.ids)}, and no finding of your last verdict is owed a row on this run. Leave closedRows out, then re-submit.`
        : `closedRows names ${idList(finding.ids)}, which is no finding of your last verdict. A row's id is one listed under "Findings to answer" — ${idList(finding.owed)}. Fix or drop those rows, then re-submit.`;
    }
    case 'closed_row_without_evidence': {
      return `closedRows marks ${idList(finding.ids)} closed without evidence. A closed row names in evidence the places that show the revised work holds what the finding's toHold asked — a part of the work (\`claim:k3\`, \`P2.S1\`, a section anchor) or a \`path:line\`; if you cannot name one, the row is not_closed. Then re-submit.`;
    }
  }
}

/**
 * The protocol rule's findings on a payload, as gate findings (`{ code, reason }`); `[]` for a
 * contract without the capability or on its doer side, or a run given no protocol context.
 * `levelOf`: the level of what a finding names, where the gate reads the lists it attests.
 */
export function protocolGateFindings<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  payload: TPayload,
  ctx: TGateCtx,
  levelOf?: FindingLevelOf,
): { code: string; reason: string; obligationIds?: string[] }[] {
  if (adapter?.side !== 'reviewer') return [];
  const context = adapter.contextOf(ctx);
  if (context === undefined) return [];
  const reviewed = boundDeliveryOf(adapter, ctx);
  const findings = reviewProtocolRule({
    context,
    reviewer: {
      findings: adapter.findingsOf(payload),
      questions: adapter.questionsOf(payload),
      ...(levelOf !== undefined && { levelOf }),
      ...(reviewed !== undefined && { reviewed }),
      ...(adapter.closedRowsOf !== undefined && { closedRows: adapter.closedRowsOf(payload) }),
    },
  });
  return findings.map((finding) => {
    const obligationIds = obligationIdsOfFinding(finding);
    return {
      code: finding.rule,
      reason: renderReviewProtocolFinding(finding),
      ...(obligationIds.length > 0 && { obligationIds }),
    };
  });
}

// The obligations a protocol finding names — its level rules' (verified-review-cycle 4.5), each
// once, recorded on the rejection beside its code; `[]` for a rule about findings alone.
function obligationIdsOfFinding(finding: ReviewProtocolFinding): string[] {
  if (
    finding.rule !== 'blocking_finding_on_non_blocking' &&
    finding.rule !== 'blocking_finding_judgement_unchecked'
  ) {
    return [];
  }
  return [...new Set(finding.findings.map((entry) => entry.obligationId))];
}
