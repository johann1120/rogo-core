// The audit's check sets (_plans/cr-retro/run-audit-service.md, 2.7): each set is the list of
// check ids it runs, in order, defined once on the Run Analysis Service's check registry and
// never changed. A new or changed check is a new set version (`audit@2`); a rebuild under it sits
// beside the older audits instead of rewriting them.
//
// `audit@2` (_plans/review-panels.md, 5.3) is `audit@1` with the document ledger's three checks
// at `@2` — they fold only the runs that are not a panel member's — and `panels.one_family@1`, the
// panels whose agents all ran on one model family.
//
// `audit@3` (_plans/settings-registry/step-execution-limits.md, 4.2) is `audit@2` with
// `steps.overran@2` in place of `@1`: the overrun window is 75 % of the step timeout the CR froze,
// not a fixed 45 minutes, so the advisory follows the timeout a CR ran with.
//
// `audit@4` (design-review-convergence 7.9, 7.10) is `audit@3` with the document ledger's checks at
// obligation granularity: `documents.disputed@2`, `documents.unattested@2` and
// `run.document_ledger@2` give way to `obligations.unanswered@1`, `obligations.unattested@1`,
// `obligations.disputed@1` (disputed when the run sealed), `obligations.ledger_mismatch@1` (a review
// attested another list than its producer stamped — must never happen) and
// `findings.off_list@1` (a blocking finding naming no disputed obligation), the rows of
// `run.obligation_ledger@1`, and the coverage gauge's rows, `run.coverage@1`.
//
// `audit@5` (design-review-convergence 8.8, 8.9) is `audit@4` with the review protocol's checks:
// `threads.unanswered@1` (a thread still owed the doer's reply at seal), `threads.escalated@1` (a
// thread that went to a person), `review.ready_check@1` (the ready-for-review turn's `changed`
// items against later disputes) and the rows of `run.review_threads@1` — every thread with its
// state, merges, cycles and escalation, every question asked before a verdict and whether it was
// answered, every follow-up and its decision.
//
// `audit@6` (in-session-doer-validation 10.3) is `audit@5` with `attestation.quality@1`, advisory:
// per reviewer — a panel member a reviewer of its own — the obligations it attested, confirmed,
// confirmed with no reason and disputed, and its confirm rate; and every obligation a panel member
// disputed and its consolidator confirmed, per panel instance, cycle and producer, a provisional
// verdict later re-run included. Read off the attempt records, members included; the rows of
// `run.obligation_ledger@1`, which leave members out, are unchanged.
// It also carries 10.4: `doer.claims@1`, advisory — per producer record and obligation it
// answered, whether code checked it (`verified: checked`), the judge made a call on the delivered
// answer, a review attested it with its own evidence, or none of these (claim-only), and what
// became of the judge's calls the doer was told of (fixed, answered, not re-judged, unresolved);
// a finding per delivered answer the judge's call still stands against — and
// `review.ready_check@2` in place of `@1`, still never failing: `@1`'s items split by which of
// the doer's checks caught each — the gate (the obligation ids on its refusals), the ready turn,
// the judge — a gate catch unknown, never guessed, on a refusal that carried no ids.
//
// `audit@7` (obligation-list-review-and-scoped-revision 4.3) is `audit@6` with
// `obligations.unattested@2` in place of `@1`: a reviewer that re-checks only what failed
// (`review-and-ship.recheckScope: failed`) carries its earlier confirms (`carriedConfirms`), and a
// carried confirm is not an unattested obligation.
//
// `audit@8` (04-join-any-session, "Audit and run audit") is `audit@7` with `steps.stepped_in@1`,
// information only (it never fails): one row per step-in — a person stepping into a running step,
// or a copy of one — with its stop wait, the talk before the carry-on and whether the carried-on
// run resumed the session; the rows of `run_insights.step_ins`.
//
// `audit@9` (15-functional-domain-gates, "Drift") is `audit@8` with `run.coverage@2` in place of
// `@1`: the coverage rows carry the functional area list's drift.
//
// `audit@10` (verified-review-cycle 0.5) is `audit@9` with the review cycle's live metrics, all
// advisory, named clear of `doer.claims@1` (which means obligation answers): `gates.rounds@1` (review
// rounds per gate), `findings.origin@1` (each round-≥2 blocking finding a repeat, fix-introduced or
// missed), `verdicts.flipped@1` (a verdict turned on an unchanged answer and unchanged cited
// files), `findings.escaped@1` (a later gate disputed what an earlier one confirmed, counted on the
// earlier gate — 7.3) and `fixes.bad@1` (fix-introduced findings per revise edit). Their per-gate
// numbers land in `run_insights.numbers` beside `run.numbers@1`'s, scopes `gate` and `gate_round`.
//
// `audit@11` (verified-review-cycle 7.3) is `audit@10` with `findings.escaped@2` in place of `@1`:
// a gate's `escaped` counts the escapes it recorded itself too (5.7, a new blocking finding on a
// part that did not change since its round before, `escapedFindings`), beside what a later gate
// disputed after it confirmed it; `escaped_recorded` is the recorded ones alone.
//
// `audit@12` (CR-17) is `audit@11` with `run.numbers@2` in place of `@1`: charged apart from
// estimated.
//
// `audit@13` (design-levels-adoption 10.1) is `audit@12` with `designs.size@1`, information only
// (it never fails): each accepted design delivery's pages and claims, as the delivery measured
// them (`change-requests/core/domain/delivery-size.ts`), in `run_insights.numbers`, scope
// `delivery`.

import type { CheckRegistry } from '../run-analysis/checks/rule-check.js';
import { AUDIT_CHECKS, type AuditSeverity, auditChecks } from './checks/index.js';
import type { ReviewProtocolReads } from './ports/ReviewProtocolReads.port.js';

const HISTORICAL_AUDIT_SETS: Readonly<Record<string, readonly string[]>> = {
  'audit@1': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'documents.disputed@1',
    'documents.unattested@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@1',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.document_ledger@1',
    'run.attempts@1',
  ],
  'audit@2': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'documents.disputed@2',
    'documents.unattested@2',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@1',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.document_ledger@2',
    'run.attempts@1',
  ],
  'audit@3': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'documents.disputed@2',
    'documents.unattested@2',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.document_ledger@2',
    'run.attempts@1',
  ],
  'audit@4': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@1',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@1',
    'run.attempts@1',
  ],
  'audit@5': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@1',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@1',
    'run.review_threads@1',
    'run.attempts@1',
  ],
  'audit@6': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@1',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@1',
    'run.review_threads@1',
    'run.attempts@1',
  ],
  'audit@7': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@1',
    'run.review_threads@1',
    'run.attempts@1',
  ],
  'audit@8': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@1',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
  ],
  // `audit@8` with `run.coverage@2` in place of `@1` (_plans/mvp-rework/15-functional-domain-
  // gates.md, "Drift"): the coverage rows carry the functional area list's drift.
  'audit@9': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@2',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
  ],
  // `audit@9` with the review cycle's live metrics (verified-review-cycle 0.5).
  'audit@10': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@2',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
    'gates.rounds@1',
    'findings.origin@1',
    'verdicts.flipped@1',
    'findings.escaped@1',
    'fixes.bad@1',
  ],
  // `audit@10` with `findings.escaped@2` in place of `@1` (verified-review-cycle 7.3).
  'audit@11': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@1',
    'run.obligation_ledger@1',
    'run.coverage@2',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
    'gates.rounds@1',
    'findings.origin@1',
    'verdicts.flipped@1',
    'findings.escaped@2',
    'fixes.bad@1',
  ],
  // `audit@11` with `run.numbers@2` in place of `@1` (CR-17): charged apart from estimated.
  'audit@12': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@2',
    'run.obligation_ledger@1',
    'run.coverage@2',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
    'gates.rounds@1',
    'findings.origin@1',
    'verdicts.flipped@1',
    'findings.escaped@2',
    'fixes.bad@1',
  ],
  // `audit@12` with `designs.size@1` (design-levels-adoption 10.1): each design's pages and claims.
  'audit@13': [
    'documents.unanswered@1',
    'documents.missing@1',
    'documents.not_checked@1',
    'documents.truncated@1',
    'documents.fresh_fallback@1',
    'obligations.unanswered@1',
    'obligations.unattested@2',
    'obligations.disputed@1',
    'obligations.ledger_mismatch@1',
    'findings.off_list@1',
    'threads.unanswered@1',
    'threads.escalated@1',
    'review.ready_check@2',
    'attestation.quality@1',
    'doer.claims@1',
    'gates.failed@1',
    'gates.bypassed@1',
    'submits.rejected@1',
    'steps.failed@1',
    'steps.overran@2',
    'tickets.waited@1',
    'cost.unpriced@1',
    'subscriptions.failovers@1',
    'panels.one_family@1',
    'record.gaps@1',
    'run.numbers@2',
    'run.obligation_ledger@1',
    'run.coverage@2',
    'run.review_threads@1',
    'run.attempts@1',
    'steps.stepped_in@1',
    'gates.rounds@1',
    'findings.origin@1',
    'verdicts.flipped@1',
    'findings.escaped@2',
    'fixes.bad@1',
    'designs.size@1',
  ],
};

const AUDIT_14 = [...(HISTORICAL_AUDIT_SETS['audit@13'] ?? []), 'run.check_waivers@1'];
const REVIEW_CHECKS = new Map([
  ['obligations.unanswered@1', 'obligations.unanswered@2'],
  ['findings.off_list@1', 'findings.off_list@2'],
  ['run.obligation_ledger@1', 'run.obligation_ledger@2'],
  ['obligations.disputed@1', 'obligations.disputed@2'],
  ['obligations.ledger_mismatch@1', 'obligations.ledger_mismatch@2'],
  ['doer.claims@1', 'doer.claims@2'],
  ['verdicts.flipped@1', 'verdicts.flipped@2'],
  ['findings.escaped@2', 'findings.escaped@3'],
  ['obligations.unattested@2', 'obligations.unattested@3'],
  ['gates.rounds@1', 'gates.rounds@2'],
]);
export const AUDIT_SETS: Readonly<Record<string, readonly string[]>> = {
  ...HISTORICAL_AUDIT_SETS,
  'audit@14': AUDIT_14,
  'audit@15': AUDIT_14.map((id) => REVIEW_CHECKS.get(id) ?? id),
};
export const CURRENT_AUDIT_SET = 'audit@15';

// A set's check ids, in order; undefined for a set that does not exist.
export function setIdsOf(name: string): readonly string[] | undefined {
  return new Map(Object.entries(AUDIT_SETS)).get(name);
}

// `audit@3` → 3: the integer an audit's claim and rows are keyed by.
export function setVersionOf(name: string): number {
  const match = /@(\d+)$/.exec(name);
  if (match?.[1] === undefined) throw new Error(`check set "${name}" carries no version`);
  return Number(match[1]);
}

// A check's title, for a person; its id when no audit check has it.
export function checkTitleOf(checkId: string): string {
  return AUDIT_CHECKS.find((c) => c.id === checkId)?.title ?? checkId;
}

// What a failure of a check means for an audit: blocking or advisory.
export function severityOf(checkId: string): AuditSeverity {
  const check = AUDIT_CHECKS.find((c) => c.id === checkId);
  if (check === undefined) throw new Error(`no audit check "${checkId}"`);
  return check.severity;
}

// What the composition root hands the checks: the reader over the registered contracts that the
// review cycle's checks read a delivery's parts through. Without one they count those `unknown`.
export interface AuditCheckDeps {
  reviewProtocol?: ReviewProtocolReads;
}

// Registers every audit check and defines every audit set: the one line the composition root
// calls, so the analysis service runs every set by name for anyone who asks.
export function registerAuditChecks(
  registry: CheckRegistry,
  deps: AuditCheckDeps = {},
): CheckRegistry {
  for (const check of auditChecks(deps.reviewProtocol)) registry.register(check);
  for (const [name, ids] of Object.entries(AUDIT_SETS)) registry.defineSet(name, ids);
  return registry;
}
