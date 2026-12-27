import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
// The run audit (_plans/cr-retro/run-audit-service.md, "The service" and "Storage"): one audit of
// one final record under one check set — the checks' outcomes counted, each check's result, and
// the rows of `run.numbers`, `run.document_ledger` (to `audit@3`), `run.obligation_ledger` and
// `run.coverage` (from `audit@4`, design-review-convergence 7.9, 7.10), `run.review_threads` (from
// `audit@5`, design-review-convergence 8.9), `attestation.quality`, `doer.claims` and
// `review.ready_check@2` (from `audit@6`, in-session-doer-validation 10.3, 10.4) and
// `run.attempts` — folded
// from the rules analysis the Run Analysis Service answered. Derived: the same analysis folds to
// the same audit.

import type { Analysis } from '../run-analysis/domain/analysis.js';
import {
  type AnsweredOutcome,
  type AnsweredRecord,
  type CheckRow,
  rulesAnswerOf,
} from '../run-analysis/domain/rules-answer.js';
import { setIdsOf } from './check-sets.js';
import type { AuditSeverity } from './checks/index.js';

export type AuditCheckStatus = AnsweredOutcome['status'];

export interface AuditCheckResult {
  checkId: string;
  status: AuditCheckStatus;
  severity: AuditSeverity;
  error: string | null;
  metrics: Record<string, number>;
}

// `gate` and `gate_round` (`audit@10`, verified-review-cycle 0.5): the review cycle's numbers per
// gate (`<producer>@<step>`) and per gate round (`<producer>@<step>#<round>`), from its checks.
export const NUMBER_SCOPES = [
  'run',
  'step',
  'model',
  'harness',
  'subscription',
  'gate',
  'gate_round',
  // A design's pages and claims (`designs.size@1`, design-levels-adoption 10.1).
  'delivery',
] as const;
export type NumberScope = (typeof NUMBER_SCOPES)[number];

export interface AuditNumber {
  scope: NumberScope;
  key: string;
  metric: string;
  value: number;
}

export interface AuditLedgerRow {
  attemptId: string;
  activityType: string;
  documentId: string;
  severity: string | null;
  claimedStatus: string | null;
  verified: string | null;
  attestation: string | null;
  attestedByAttemptId: string | null;
  notDeliveredTo: string | null;
}

// `run.obligation_ledger@1`'s rows: obligations × attempts (`checks/run-obligation-ledger.ts`).
export interface AuditObligationRow {
  attemptId: string;
  activityType: string;
  // `doer` | `reviewer` | `panel_member`.
  role: string;
  // The doer the obligation is owed by: the attempt's own type for a doer row.
  producer: string;
  producerAttemptId: string | null;
  // `<documentId>#<n>`, or the document id on a record from before the ledger.
  obligationId: string;
  documentId: string;
  n: number | null;
  level: string | null;
  // `obligation` | `document`.
  granularity: string;
  ledgerDigest: string | null;
  digestMatch: boolean | null;
  answer: string | null;
  verified: string | null;
  locator: string | null;
  reason: string | null;
  assessment: string | null;
  findings: number | null;
  blockingFindings: number | null;
  // On a producer record's last attempt: where it stood, and over its chain.
  standing: string | null;
  final: boolean | null;
  disputes: number | null;
  resolved: boolean | null;
  doerFlow?: string | null;
  obligationDigest?: string | null;
  answerOwed?: boolean | null;
  answered?: boolean | null;
  evidenceOwed?: boolean | null;
  evidenceSupplied?: boolean | null;
  reviewOwed?: boolean | null;
  carriedFrom?: string | null;
  reopened?: boolean | null;
}

// `run.coverage@1`'s rows: the coverage gauge's facts (`checks/coverage.ts`); `@2`'s add the CR
// functional area list's drift (15-functional-domain-gates).
export interface AuditCoverageRow {
  // `area` | `path` | `off_list` | `refused`; from `@2` also `fa_added` | `fa_dropped` | `fa_off_list`.
  kind: string;
  key: string;
  activityType: string | null;
  source: string | null;
  area: string | null;
  concern: string | null;
  weight: string | null;
  detail: string | null;
  listed: boolean | null;
  reached: number | null;
  generic: number | null;
  uncovered: boolean | null;
}

// `run.review_threads@1`'s rows: every review thread, question and follow-up
// (`checks/run-review-threads.ts`).
export interface AuditReviewThreadRow {
  // `thread` | `question` | `follow_up`.
  kind: string;
  // The gate step (`default-cr-5`, `phase-1--default-phase-2`).
  stepId: string;
  // A thread's id (`T3`), a question's `<attempt>/<question id>`, a follow-up's finding id.
  ref: string;
  // The gate's producer, when a reply named it.
  producer: string | null;
  // Who opened the thread, asked the question or raised the follow-up.
  activityType: string | null;
  obligationId: string | null;
  // A thread's state at seal; a follow-up's decision.
  state: string | null;
  blocking: boolean | null;
  outOfScope: boolean | null;
  reviewers: number | null;
  merged: number | null;
  openedRound: number | null;
  lastRound: number | null;
  rounds: number | null;
  disagreeRounds: number | null;
  escalatedRound: number | null;
  replies: number | null;
  closes: number | null;
  // A question's gate cycle, and whether it was answered.
  cycle: number | null;
  answered: boolean | null;
  // A deferred thread's follow-up decision.
  followUp: string | null;
}

// `attestation.quality@1`'s rows (`checks/attestation-quality.ts`): how each reviewer attested,
// and every obligation a panel member disputed and its consolidator confirmed.
export interface AuditAttestationRow {
  // `reviewer` | `divergence`.
  kind: string;
  // `<attemptId>/<producer>` for a reviewer row, `<attemptId>/<producer>/<obligationId>` for a
  // divergence.
  key: string;
  // The reviewer's attempt; a divergence's consolidator's.
  attemptId: string;
  activityType: string;
  // Its activity type, a member's key after it (`design_review_l3~m2`).
  reviewer: string;
  // `reviewer` | `consolidator` | `panel_member`.
  role: string;
  memberKey: string | null;
  // The panel instance: its consolidator's record.
  panelRecordId: string | null;
  stepId: string | null;
  cycle: number | null;
  producer: string;
  // A divergence's obligation.
  obligationId: string | null;
  // A provisional verdict a re-run replaced.
  superseded: boolean;
  // A person delivered it.
  person: boolean;
  // A reviewer row's counts.
  attested: number | null;
  confirmed: number | null;
  confirmedNoReason: number | null;
  disputed: number | null;
  confirmRate: number | null;
  // A divergence's disputing members: how many, their keys (`m1,m2`), the consolidator's reason
  // and the first disputing member's.
  membersDisputing: number | null;
  disputedBy: string | null;
  reason: string | null;
  memberReason: string | null;
}

// `doer.claims@1`'s rows (`checks/doer-claims.ts`): what backed each of a doer's claims, and the
// judge's outcomes per producer record.
export interface AuditDoerClaimRow {
  // `claim` | `judge`.
  kind: string;
  // `<attemptId>/<obligationId>` for a claim, `<attemptId>` for a judge row.
  key: string;
  // The producer record's last attempt.
  attemptId: string;
  activityType: string;
  phaseId: string | null;
  // The latest record of its producer chain: what the run sealed with.
  final: boolean;
  // A claim's obligation and answer.
  obligationId: string | null;
  documentId: string | null;
  n: number | null;
  level: string | null;
  answer: string | null;
  verified: string | null;
  // What backed it: code, the judge on the delivered answer, a review with its own evidence.
  codeChecked: boolean | null;
  judged: boolean | null;
  // The judge's result on the delivered answer, its call, a `not_checked` one's reason, and
  // whether the doer replied.
  judgeResult: string | null;
  judgeCall: string | null;
  judgeReason: string | null;
  judgeReply: boolean | null;
  attested: boolean | null;
  // The review types that attested it with evidence (`design_review_l1,design_review_l3`).
  attestedBy: string | null;
  // `code_checked` | `judged` | `reviewer_attested` | `claim_only`: the strongest backing.
  claimClass: string | null;
  // `fixed` | `answered` | `not_rejudged` | `unresolved`, when the doer was told of a call
  // against the answer.
  judgeFix: string | null;
  // A judge row's counts.
  rounds: number | null;
  calls: number | null;
  supports: number | null;
  contradicts: number | null;
  unsupported: number | null;
  notChecked: number | null;
  dropped: number | null;
  calledOut: number | null;
  fixed: number | null;
  answered: number | null;
  notRejudged: number | null;
  unresolved: number | null;
}

// `review.ready_check@2`'s rows (`checks/review-ready-check-v2.ts`): each item a run's in-session
// checks caught or its ready turn answered, by which check caught it.
export interface AuditReadyCheckRow {
  attemptId: string;
  activityType: string;
  // `doer` | `reviewer`.
  role: string;
  ref: string;
  // `obligation` | `thread` | `other`.
  kind: string;
  // The ready turn's `confirmed` | `changed`; null when it did not ask.
  outcome: string | null;
  // Null where the check does not read the item (a thread), or — the gate — its catches are
  // unknown (a refusal stored without its obligation ids).
  caughtByGate: boolean | null;
  caughtByReadyCheck: boolean;
  caughtByJudge: boolean | null;
  judgeDropped: boolean | null;
  // `gate` | `ready_check` | `judge` | `none` | `unknown`.
  caughtBy: string;
  disputedLater: boolean | null;
  disputedBy: string | null;
}

export interface AuditAttemptRow {
  attemptId: string;
  activityRecordId: string;
  activityType: string;
  stepKey: string | null;
  status: string;
  trigger: string | null;
  error: string | null;
  harness: string | null;
  model: string | null;
  subscription: string | null;
  startedAt: Date | null;
  durationMs: number | null;
  ticketWaitMs: number;
}

// `steps.stepped_in@1`'s rows (`checks/steps-stepped-in.ts`): one per step-in on the CR
// (04-join-any-session) — a person stepping into a running step (`steer`) or asking a copy.
export interface AuditStepInRow {
  stepInId: string;
  activityRecordId: string;
  activityType: string | null;
  phaseId: string | null;
  mode: string;
  by: string | null;
  outcome: string | null;
  requestedAt: Date | null;
  // From the request to the stop.
  stopWaitMs: number | null;
  // A steer's talk with the stopped run, until it was carried on or ended.
  chatMs: number | null;
  carriedOn: boolean;
  // Whether the carried-on run resumed the session (false: it started fresh); null until known.
  resumed: boolean | null;
  carryOnRecordId: string | null;
}

export interface NewRunAudit {
  id: string;
  recordId: string;
  checkSet: string;
  setVersion: number;
  analysisId: string;
  rebuild: boolean;
  changeRequestId: string;
  crNumber: number;
  customerId: string | null;
  repositoryId: string | null;
  crStatus: string | null;
  sealedAt: Date | null;
  // Every check of the set has an outcome.
  complete: boolean;
  // Blocking checks that failed or errored, and every check with no outcome.
  blockingFailed: number;
  // Advisory checks that failed or errored.
  advisoryFailed: number;
  errored: number;
  passed: number;
  checks: AuditCheckResult[];
  numbers: AuditNumber[];
  ledger: AuditLedgerRow[];
  obligations: AuditObligationRow[];
  coverage: AuditCoverageRow[];
  reviewThreads: AuditReviewThreadRow[];
  attestations: AuditAttestationRow[];
  doerClaims: AuditDoerClaimRow[];
  readyChecks: AuditReadyCheckRow[];
  attempts: AuditAttemptRow[];
  stepIns: AuditStepInRow[];
}

export interface RunAudit extends NewRunAudit {
  auditedAt: Date;
}

// Who is auditing a record under a set version. Taken before the analysis runs, so two triggers
// make one analysis and one audit.
export interface AuditClaim {
  recordId: string;
  checkSet: string;
  setVersion: number;
  state: 'pending' | 'done';
  analysisId: string | null;
  claimedAt: Date;
  claimedBy: string;
  // The first claim: a takeover moves `claimedAt`, not this.
  createdAt: Date;
}

// A check set as the fold needs it: its name, its version and its check ids in order.
export interface AuditSetSpec {
  name: string;
  version: number;
  checkIds: readonly string[];
}

export class AuditFoldError extends Error {
  constructor(reason: string) {
    super(`run audit: ${reason}`);
    this.name = 'AuditFoldError';
  }
}

// The checks whose rows are numbers: `run.numbers`, the review cycle's per-gate numbers
// (`audit@10`) and each design's size (`audit@13`) — each keyed by its own scope and metric, so no
// two write the same number.
const NUMBER_CHECKS = [
  'run.check_waivers',
  'run.numbers',
  'gates.rounds',
  'findings.origin',
  'verdicts.flipped',
  'findings.escaped',
  'fixes.bad',
  'designs.size',
] as const;

// One analysis of one record, folded into its audit. Throws when the analysis is not an answered
// rules analysis of the record.
export function foldAudit(input: {
  id: string;
  recordId: string;
  analysis: Analysis;
  set: AuditSetSpec;
  severityOf: (checkId: string) => AuditSeverity;
  rebuild: boolean;
}): NewRunAudit {
  const { analysis, set, recordId } = input;
  const answer = analysis.state === 'answered' ? rulesAnswerOf(analysis) : null;
  if (answer === null)
    throw new AuditFoldError(`analysis ${analysis.id} is no answered rules analysis`);
  const record = answer.records.find((r) => r.recordId === recordId);
  if (record === undefined)
    throw new AuditFoldError(`analysis ${analysis.id} read no record ${recordId}`);
  const outcomes = new Map(
    answer.outcomes.filter((o) => o.recordId === recordId).map((o) => [o.checkId, o]),
  );

  const { checks, ...counts } = tally(set, input.severityOf, outcomes);
  const rowsOf = (name: string): CheckRow[] =>
    [...outcomes.values()].find((o) => checkName(o.checkId) === name)?.rows ?? [];
  // One version's rows only: an older version of the check keeps its rows to itself.
  const rowsOfCheck = (checkId: string): CheckRow[] => outcomes.get(checkId)?.rows ?? [];

  return {
    id: input.id,
    recordId,
    checkSet: set.name,
    setVersion: set.version,
    analysisId: analysis.id,
    rebuild: input.rebuild,
    ...headerOf(record),
    complete: checks.length === set.checkIds.length,
    ...counts,
    checks,
    numbers: NUMBER_CHECKS.flatMap((name) => rowsOf(name)).flatMap((row) => numberOf(row)),
    ledger: rowsOf('run.document_ledger').flatMap((row) => ledgerRowOf(row)),
    obligations: rowsOf('run.obligation_ledger').flatMap((row) => obligationRowOf(row)),
    coverage: rowsOf('run.coverage').flatMap((row) => coverageRowOf(row)),
    reviewThreads: rowsOf('run.review_threads').flatMap((row) => reviewThreadRowOf(row)),
    attestations: rowsOf('attestation.quality').flatMap((row) => attestationRowOf(row)),
    doerClaims: rowsOf('doer.claims').flatMap((row) => doerClaimRowOf(row)),
    readyChecks: [
      ...new Map(
        rowsOfCheck('review.ready_check@2')
          .flatMap((row) => readyCheckRowOf(row))
          .map((row) => [canonicalJson([row.attemptId, row.ref]), row]),
      ).values(),
    ],
    attempts: rowsOf('run.attempts').flatMap((row) => attemptRowOf(row)),
    stepIns: rowsOf('steps.stepped_in').flatMap((row) => stepInRowOf(row)),
  };
}

// Each check of the set with its outcome, counted: a blocking check that failed or errored, or any
// check with no outcome, is a blocking failure; an advisory one that failed or errored, advisory.
function tally(
  set: AuditSetSpec,
  severityOf: (checkId: string) => AuditSeverity,
  outcomes: ReadonlyMap<string, AnsweredOutcome>,
): Pick<NewRunAudit, 'checks' | 'blockingFailed' | 'advisoryFailed' | 'errored' | 'passed'> {
  const checks: AuditCheckResult[] = [];
  const counts = { blockingFailed: 0, advisoryFailed: 0, errored: 0, passed: 0 };
  for (const checkId of set.checkIds) {
    const outcome = outcomes.get(checkId);
    if (outcome === undefined) {
      counts.blockingFailed += 1;
      continue;
    }
    const severity = severityOf(checkId);
    checks.push({
      checkId,
      status: outcome.status,
      severity,
      error: outcome.error ?? null,
      metrics: outcome.metrics,
    });
    if (outcome.status === 'pass') counts.passed += 1;
    if (outcome.status === 'error') counts.errored += 1;
    if (outcome.status !== 'fail' && outcome.status !== 'error') continue;
    if (severity === 'blocking') counts.blockingFailed += 1;
    else counts.advisoryFailed += 1;
  }
  return { checks, ...counts };
}

// `run.numbers@1` → `run.numbers`: a set version may carry a newer version of a row check.
function checkName(checkId: string): string {
  const at = checkId.lastIndexOf('@');
  return at === -1 ? checkId : checkId.slice(0, at);
}

function headerOf(
  record: AnsweredRecord,
): Pick<
  NewRunAudit,
  'changeRequestId' | 'crNumber' | 'customerId' | 'repositoryId' | 'crStatus' | 'sealedAt'
> {
  return {
    changeRequestId: record.changeRequestId,
    crNumber: record.crNumber,
    customerId: record.customerId,
    repositoryId: record.repositoryId,
    crStatus: record.crStatus,
    sealedAt: record.sealedAt === null ? null : new Date(record.sealedAt),
  };
}

// ── rows, read defensively: a row the check did not shape is left out, never a failed audit ──

function text(row: CheckRow, key: string): string | null {
  const value = new Map(Object.entries(row)).get(key);
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : String(value);
}

function number(row: CheckRow, key: string): number | null {
  const value = new Map(Object.entries(row)).get(key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function dateOf(value: string | null): Date | null {
  if (value === null) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function numberOf(row: CheckRow): AuditNumber[] {
  const scope = text(row, 'scope');
  const key = text(row, 'key');
  const metric = text(row, 'metric');
  const value = number(row, 'value');
  if (!NUMBER_SCOPES.includes(scope as NumberScope)) return [];
  if (key === null || metric === null || value === null) return [];
  return [{ scope: scope as NumberScope, key, metric, value }];
}

function ledgerRowOf(row: CheckRow): AuditLedgerRow[] {
  const attemptId = text(row, 'attemptId');
  const activityType = text(row, 'activityType');
  const documentId = text(row, 'documentId');
  if (attemptId === null || activityType === null || documentId === null) return [];
  return [
    {
      attemptId,
      activityType,
      documentId,
      severity: text(row, 'severity'),
      claimedStatus: text(row, 'claimedStatus'),
      verified: text(row, 'verified'),
      attestation: text(row, 'attestation'),
      attestedByAttemptId: text(row, 'attestedByAttemptId'),
      notDeliveredTo: text(row, 'notDeliveredTo'),
    },
  ];
}

function flag(row: CheckRow, key: string): boolean | null {
  const value = new Map(Object.entries(row)).get(key);
  return typeof value === 'boolean' ? value : null;
}

function count(row: CheckRow, key: string): number | null {
  const value = number(row, key);
  return value === null ? null : Math.round(value);
}

function obligationRowOf(row: CheckRow): AuditObligationRow[] {
  const attemptId = text(row, 'attemptId');
  const activityType = text(row, 'activityType');
  const role = text(row, 'role');
  const producer = text(row, 'producer');
  const obligationId = text(row, 'obligationId');
  const documentId = text(row, 'documentId');
  if (
    attemptId === null ||
    activityType === null ||
    role === null ||
    producer === null ||
    obligationId === null ||
    documentId === null
  )
    return [];
  return [
    {
      attemptId,
      activityType,
      role,
      producer,
      producerAttemptId: text(row, 'producerAttemptId'),
      obligationId,
      documentId,
      n: count(row, 'n'),
      level: text(row, 'level'),
      granularity: text(row, 'granularity') ?? 'obligation',
      ledgerDigest: text(row, 'ledgerDigest'),
      digestMatch: flag(row, 'digestMatch'),
      answer: text(row, 'answer'),
      verified: text(row, 'verified'),
      locator: text(row, 'locator'),
      reason: text(row, 'reason'),
      assessment: text(row, 'assessment'),
      findings: count(row, 'findings'),
      blockingFindings: count(row, 'blockingFindings'),
      standing: text(row, 'standing'),
      final: flag(row, 'final'),
      disputes: count(row, 'disputes'),
      resolved: flag(row, 'resolved'),
      doerFlow: text(row, 'doerFlow'),
      obligationDigest: text(row, 'obligationDigest'),
      answerOwed: flag(row, 'answerOwed'),
      answered: flag(row, 'answered'),
      evidenceOwed: flag(row, 'evidenceOwed'),
      evidenceSupplied: flag(row, 'evidenceSupplied'),
      reviewOwed: flag(row, 'reviewOwed'),
      carriedFrom: text(row, 'carriedFrom'),
      reopened: flag(row, 'reopened'),
    },
  ];
}

function coverageRowOf(row: CheckRow): AuditCoverageRow[] {
  const kind = text(row, 'kind');
  const key = text(row, 'key');
  if (kind === null || key === null) return [];
  return [
    {
      kind,
      key,
      activityType: text(row, 'activityType'),
      source: text(row, 'source'),
      area: text(row, 'area'),
      concern: text(row, 'concern'),
      weight: text(row, 'weight'),
      detail: text(row, 'detail'),
      listed: flag(row, 'listed'),
      reached: count(row, 'reached'),
      generic: count(row, 'generic'),
      uncovered: flag(row, 'uncovered'),
    },
  ];
}

function reviewThreadRowOf(row: CheckRow): AuditReviewThreadRow[] {
  const kind = text(row, 'kind');
  const stepId = text(row, 'stepId');
  const ref = text(row, 'ref');
  if (kind === null || stepId === null || ref === null) return [];
  return [
    {
      kind,
      stepId,
      ref,
      producer: text(row, 'producer'),
      activityType: text(row, 'activityType'),
      obligationId: text(row, 'obligationId'),
      state: text(row, 'state'),
      blocking: flag(row, 'blocking'),
      outOfScope: flag(row, 'outOfScope'),
      reviewers: count(row, 'reviewers'),
      merged: count(row, 'merged'),
      openedRound: count(row, 'openedRound'),
      lastRound: count(row, 'lastRound'),
      rounds: count(row, 'rounds'),
      disagreeRounds: count(row, 'disagreeRounds'),
      escalatedRound: count(row, 'escalatedRound'),
      replies: count(row, 'replies'),
      closes: count(row, 'closes'),
      cycle: count(row, 'cycle'),
      answered: flag(row, 'answered'),
      followUp: text(row, 'followUp'),
    },
  ];
}

function rateOf(row: CheckRow, key: string): number | null {
  const value = number(row, key);
  return value === null ? null : Math.min(1, Math.max(0, value));
}

function attestationRowOf(row: CheckRow): AuditAttestationRow[] {
  const kind = text(row, 'kind');
  const key = text(row, 'key');
  const attemptId = text(row, 'attemptId');
  const activityType = text(row, 'activityType');
  const reviewer = text(row, 'reviewer');
  const role = text(row, 'role');
  const producer = text(row, 'producer');
  if (
    kind === null ||
    key === null ||
    attemptId === null ||
    activityType === null ||
    reviewer === null ||
    role === null ||
    producer === null
  )
    return [];
  return [
    {
      kind,
      key,
      attemptId,
      activityType,
      reviewer,
      role,
      memberKey: text(row, 'memberKey'),
      panelRecordId: text(row, 'panelRecordId'),
      stepId: text(row, 'stepId'),
      cycle: count(row, 'cycle'),
      producer,
      obligationId: text(row, 'obligationId'),
      superseded: flag(row, 'superseded') === true,
      person: flag(row, 'person') === true,
      attested: count(row, 'attested'),
      confirmed: count(row, 'confirmed'),
      confirmedNoReason: count(row, 'confirmedNoReason'),
      disputed: count(row, 'disputed'),
      confirmRate: rateOf(row, 'confirmRate'),
      membersDisputing: count(row, 'membersDisputing'),
      disputedBy: text(row, 'disputedBy'),
      reason: text(row, 'reason'),
      memberReason: text(row, 'memberReason'),
    },
  ];
}

function doerClaimRowOf(row: CheckRow): AuditDoerClaimRow[] {
  const kind = text(row, 'kind');
  const key = text(row, 'key');
  const attemptId = text(row, 'attemptId');
  const activityType = text(row, 'activityType');
  if (kind === null || key === null || attemptId === null || activityType === null) return [];
  return [
    {
      kind,
      key,
      attemptId,
      activityType,
      phaseId: text(row, 'phaseId'),
      final: flag(row, 'final') === true,
      obligationId: text(row, 'obligationId'),
      documentId: text(row, 'documentId'),
      n: count(row, 'n'),
      level: text(row, 'level'),
      answer: text(row, 'answer'),
      verified: text(row, 'verified'),
      codeChecked: flag(row, 'codeChecked'),
      judged: flag(row, 'judged'),
      judgeResult: text(row, 'judgeResult'),
      judgeCall: text(row, 'judgeCall'),
      judgeReason: text(row, 'judgeReason'),
      judgeReply: flag(row, 'judgeReply'),
      attested: flag(row, 'attested'),
      attestedBy: text(row, 'attestedBy'),
      claimClass: text(row, 'claimClass'),
      judgeFix: text(row, 'judgeFix'),
      rounds: count(row, 'rounds'),
      calls: count(row, 'calls'),
      supports: count(row, 'supports'),
      contradicts: count(row, 'contradicts'),
      unsupported: count(row, 'unsupported'),
      notChecked: count(row, 'notChecked'),
      dropped: count(row, 'dropped'),
      calledOut: count(row, 'calledOut'),
      fixed: count(row, 'fixed'),
      answered: count(row, 'answered'),
      notRejudged: count(row, 'notRejudged'),
      unresolved: count(row, 'unresolved'),
    },
  ];
}

function readyCheckRowOf(row: CheckRow): AuditReadyCheckRow[] {
  const attemptId = text(row, 'attemptId');
  const activityType = text(row, 'activityType');
  const role = text(row, 'role');
  const ref = text(row, 'ref');
  const kind = text(row, 'kind');
  const caughtBy = text(row, 'caughtBy');
  if (
    attemptId === null ||
    activityType === null ||
    role === null ||
    ref === null ||
    kind === null ||
    caughtBy === null
  )
    return [];
  return [
    {
      attemptId,
      activityType,
      role,
      ref,
      kind,
      outcome: text(row, 'outcome'),
      caughtByGate: flag(row, 'caughtByGate'),
      caughtByReadyCheck: flag(row, 'caughtByReadyCheck') === true,
      caughtByJudge: flag(row, 'caughtByJudge'),
      judgeDropped: flag(row, 'judgeDropped'),
      caughtBy,
      disputedLater: flag(row, 'disputedLater'),
      disputedBy: text(row, 'disputedBy'),
    },
  ];
}

function attemptRowOf(row: CheckRow): AuditAttemptRow[] {
  const attemptId = text(row, 'attemptId');
  const activityRecordId = text(row, 'activityRecordId');
  const activityType = text(row, 'activityType');
  const status = text(row, 'status');
  if (attemptId === null || activityRecordId === null || activityType === null || status === null)
    return [];
  const duration = number(row, 'durationMs');
  return [
    {
      attemptId,
      activityRecordId,
      activityType,
      stepKey: text(row, 'stepKey'),
      status,
      trigger: text(row, 'trigger'),
      error: text(row, 'error'),
      harness: text(row, 'harness'),
      model: text(row, 'model'),
      subscription: text(row, 'subscription'),
      startedAt: dateOf(text(row, 'startedAt')),
      durationMs: duration === null ? null : Math.round(duration),
      ticketWaitMs: Math.round(number(row, 'ticketWaitMs') ?? 0),
    },
  ];
}

function stepInRowOf(row: CheckRow): AuditStepInRow[] {
  const stepInId = text(row, 'stepInId');
  const activityRecordId = text(row, 'activityRecordId');
  const mode = text(row, 'mode');
  if (stepInId === null || activityRecordId === null || mode === null) return [];
  return [
    {
      stepInId,
      activityRecordId,
      activityType: text(row, 'activityType'),
      phaseId: text(row, 'phaseId'),
      mode,
      by: text(row, 'by'),
      outcome: text(row, 'outcome'),
      requestedAt: dateOf(text(row, 'requestedAt')),
      stopWaitMs: count(row, 'stopWaitMs'),
      chatMs: count(row, 'chatMs'),
      carriedOn: flag(row, 'carriedOn') === true,
      resumed: flag(row, 'resumed'),
      carryOnRecordId: text(row, 'carryOnRecordId'),
    },
  ];
}

const COVERAGE_KINDS = ['area', 'path', 'off_list', 'refused'];
const REVIEW_ROW_KINDS = ['thread', 'question', 'follow_up'];
const ATTESTATION_ROW_KINDS = ['reviewer', 'divergence'];
const DOER_CLAIM_ROW_KINDS = ['claim', 'judge'];

// `T2` before `T10`.
function byThreadRef(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

// An audit's rows in one order, whichever store read them: checks in their set's order, numbers by
// scope, key and metric, attempts as they started, the ledgers by their attempts' order, coverage
// by kind and key, review threads by kind, step and id, attestations and doer claims by kind, their
// attempts' order and key, ready-check items by their attempts' order and ref, step-ins as they
// were asked.
export function inCanonicalOrder<T extends NewRunAudit>(audit: T): T {
  const setIds = setIdsOf(audit.checkSet) ?? [];
  const checkRank = (id: string): number => {
    const at = setIds.indexOf(id);
    return at === -1 ? setIds.length : at;
  };
  const attempts = audit.attempts.toSorted(
    (a, b) =>
      (a.startedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
        (b.startedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
      a.attemptId.localeCompare(b.attemptId),
  );
  const attemptRank = new Map(attempts.map((a, i) => [a.attemptId, i]));
  const rankOf = (attemptId: string): number => attemptRank.get(attemptId) ?? attempts.length;
  return {
    ...audit,
    checks: audit.checks.toSorted(
      (a, b) => checkRank(a.checkId) - checkRank(b.checkId) || a.checkId.localeCompare(b.checkId),
    ),
    numbers: audit.numbers.toSorted(
      (a, b) =>
        NUMBER_SCOPES.indexOf(a.scope) - NUMBER_SCOPES.indexOf(b.scope) ||
        a.key.localeCompare(b.key) ||
        a.metric.localeCompare(b.metric),
    ),
    attempts,
    ledger: audit.ledger.toSorted(
      (a, b) =>
        rankOf(a.attemptId) - rankOf(b.attemptId) ||
        a.attemptId.localeCompare(b.attemptId) ||
        a.documentId.localeCompare(b.documentId),
    ),
    obligations: audit.obligations.toSorted(
      (a, b) =>
        rankOf(a.attemptId) - rankOf(b.attemptId) ||
        a.attemptId.localeCompare(b.attemptId) ||
        a.producer.localeCompare(b.producer) ||
        a.obligationId.localeCompare(b.obligationId),
    ),
    coverage: audit.coverage.toSorted(
      (a, b) =>
        COVERAGE_KINDS.indexOf(a.kind) - COVERAGE_KINDS.indexOf(b.kind) ||
        a.key.localeCompare(b.key),
    ),
    reviewThreads: audit.reviewThreads.toSorted(
      (a, b) =>
        REVIEW_ROW_KINDS.indexOf(a.kind) - REVIEW_ROW_KINDS.indexOf(b.kind) ||
        a.stepId.localeCompare(b.stepId) ||
        byThreadRef(a.ref, b.ref),
    ),
    attestations: audit.attestations.toSorted(
      (a, b) =>
        ATTESTATION_ROW_KINDS.indexOf(a.kind) - ATTESTATION_ROW_KINDS.indexOf(b.kind) ||
        rankOf(a.attemptId) - rankOf(b.attemptId) ||
        a.key.localeCompare(b.key),
    ),
    doerClaims: audit.doerClaims.toSorted(
      (a, b) =>
        DOER_CLAIM_ROW_KINDS.indexOf(a.kind) - DOER_CLAIM_ROW_KINDS.indexOf(b.kind) ||
        rankOf(a.attemptId) - rankOf(b.attemptId) ||
        a.key.localeCompare(b.key),
    ),
    readyChecks: audit.readyChecks.toSorted(
      (a, b) =>
        rankOf(a.attemptId) - rankOf(b.attemptId) ||
        a.attemptId.localeCompare(b.attemptId) ||
        a.ref.localeCompare(b.ref),
    ),
    stepIns: audit.stepIns.toSorted(
      (a, b) =>
        (a.requestedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
          (b.requestedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
        a.stepInId.localeCompare(b.stepInId),
    ),
  };
}
