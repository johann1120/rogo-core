// The validation record (in-session-doer-validation 5.6): what the server saw happen to a doer's
// answers inside its own session — every round of the independent obligation judge, the doer's
// replies to it, the questions the ready-for-review turn issued, and every follow-up a bound
// dropped. Server-owned: the model never writes it, and what it says is never the doer's word.
//
// It lives ON THE DRAFT (`outputData.validationRecord`, `DraftState`), so a worker restart finds
// it where it left it: a round the judge never finished is closed `not_checked` before the
// delivery (`closeUnfinishedRounds`), never left open or read as a pass. Kept for every round,
// whatever the outcome — a judge that timed out is a round too.
//
// Keyed by activity record (the record it is on), work digest, obligation and round. The work
// digest is a hash of the judged ANSWER — obligation, status, locator (and `locators`) — so a
// delivered payload's answer can be matched to the call made on it without reading anything
// again; what the cited bytes said is kept beside it (`excerptDigest`) and decides only whether a fix in the work is
// judged again. The judge's result and the doer's reply are kept apart.
//
// The delivery carries a summary under `outputData.validation` (`deliveredValidation`): per `must`
// answered holds, the judge's latest call on THAT answer — a call made on an earlier answer is
// not trusted — for the reviewers (6.3), the audit (10.1, 10.4) and the UI (11.4).
//
// A doer's revise (obligation-list-review-and-scoped-revision 3.3) starts its record from its
// base's (`seededValidationRecord`): the judge's standing call on each obligation as the base
// delivered it, marked `carriedFrom` — so an answer the revise carries unchanged, on the same
// bytes, keeps its judgement and is not asked again, and one it changed is judged like any other.
// What the base's run did for itself — its rounds, its ready turns, its scripts — is its own.

import type {
  Claim,
  ClaimVerdict,
  ClaimVerdictEntry,
  CompletionUnavailable,
  DocumentCheckEntry,
  DocumentConformance,
  DroppedFollowUp,
  FollowUpBoundKind,
  IssuedQuestionEntry,
  JudgedEntry,
  JudgeResult,
  JudgeRound,
  Obligation,
  ObligationAnswer,
  RepoCheckEntry,
  ValidationRecord,
} from '@rogo/api-schemas';
import {
  answerRowsOf,
  claimVerdictSchema,
  furtherLocatorsOf,
  validationRecordSchema,
} from '@rogo/api-schemas';

import type { DocumentConformanceGateContext } from '../../../governance/core/obligation-ledger/conformance-rule.js';
import { doerLedgerOf } from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getLogger } from '../../../logger.js';
import {
  claimDigest,
  claimInputsDigest,
  latestVerdictOf,
  normalisedCounterEvidence,
} from '../../../shared/core/domain/citation/index.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';

// Where the full record sits on the draft, and where the delivery's summary sits on the output.
// Two keys on purpose: the output is merged over the draft (`engine.ts`), and the summary must
// never overwrite the rounds it summarises.
export const VALIDATION_RECORD_KEY = 'validationRecord';
export const VALIDATION_OUTPUT_KEY = 'validation';

// The record's stored shape — its schema, its entries' and their result words — is the one in
// `@rogo/api-schemas` (`change-requests/validation-record.ts`), which the web and the run audit
// read it through too; the functions over it stay here.
export type {
  ClaimVerdictEntry,
  DocumentCheckEntry,
  FollowUpBoundKind,
  JudgedEntry,
  JudgeResult,
  ValidationRecord,
} from '@rogo/api-schemas';

// Why an answer has no call in a round.
export const NOT_CHECKED_REASONS = [
  // The judge's own (`ObligationJudgeUnavailable`).
  'no_independent_model',
  'timeout',
  'invalid',
  'failed',
  // Too little of the attempt left to ask.
  'deadline',
  // The doer's (one-citation-reader-and-shared-helpers 1.1, 4.3): the citation reader found it
  // missing (`found: false`) — no such file, section, line, test or symbol. Told to the doer once
  // per answer (`workDigest`, 1.2); the same answer again is recorded with this reason and not told.
  'excerpt_unavailable',
  // Not the doer's (1.1, 4.3): the citation reader could not check it (`found: null`), for its own
  // reason — recorded, never told. A file past the size cap, a link resolving outside the worktree,
  // a read that failed, past the cap on files read (the reader's `cap`); the bytes not read, no
  // listing to search a bare test name in, test titles that are generated, a test file in a
  // language with no title reader (Python, Go, Ruby — one-citation-reader 7.1), no test file in the
  // document's scope, a test before the work's code exists (a design's or a plan's — not told).
  'oversized',
  'outside_worktree',
  'unreadable',
  'over_file_cap',
  'not_read',
  'no_snapshot',
  'title_generated',
  'no_title_reader',
  'no_test_files',
  'test_not_written',
  // A directory, on a record from before 4.3: one is now judged on its entries.
  'not_a_file',
  // The judge answered and left this answer out.
  'omitted',
  'round_cap',
  'call_cap',
  // The round never finished — the worker restarted, or the run ended, mid-call.
  'interrupted',
  // Delivered with no round on this answer at all.
  'not_judged',
] as const;
export type NotCheckedReason = (typeof NOT_CHECKED_REASONS)[number];

// The reason on a `dropped` call the judge check kept back itself: the run had spent its dispute
// allowance (`harnesses.headless.obligationJudgeDisputeRounds`), so the call goes to the reviewers,
// not the doer.
export const JUDGE_DISPUTE_ALLOWANCE_REASON = 'dispute_allowance';

/**
 * A round's calls past the dispute allowance: each `contradicts` / `unsupported` becomes
 * `dropped`, its call kept, the allowance as the reason. Every other entry as it is.
 */
export function disputesDroppedAtAllowance(entries: readonly JudgedEntry[]): JudgedEntry[] {
  return entries.map((entry) =>
    entry.result === 'contradicts' || entry.result === 'unsupported'
      ? {
          ...entry,
          result: 'dropped' as const,
          call: entry.result,
          reason: JUDGE_DISPUTE_ALLOWANCE_REASON,
        }
      : entry,
  );
}

export function emptyValidationRecord(activityRecordId: string | null): ValidationRecord {
  return {
    version: 1,
    activityRecordId,
    judge: { rounds: [], results: [], replies: [] },
    readyCheck: [],
    droppedFollowUps: [],
  };
}

/** A persisted record, or undefined when there is none or it does not parse. Never throws. */
export function parseValidationRecord(raw: unknown): ValidationRecord | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = validationRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

// ── The answers a judge is asked about ───────────────────────────────────────

// One `must` obligation answered `holds` with a locator — what the judge is asked about, what the
// delivery reports on.
export interface JudgedAnswer {
  obligation: Obligation;
  // A stored answer may carry the reply its doer gave the retired judge (11.4).
  item: ObligationAnswer & { locator: string; judgeReply?: string | undefined };
  workDigest: string;
}

/**
 * The hash of one answer as the judge is asked about it: obligation, status, locator — and its
 * further `locators` (developer-loop-speed-and-judge-convergence 3.3), hashed only when it gives
 * any, so an answer with `locator` alone hashes as it always has; and a table item's `rows`
 * (verified-review-cycle 4.2), hashed only when it gives them, so a changed row is a changed
 * answer (a reviewer's confirm of it lapses) and every other answer keeps its digest.
 */
export function answerDigest(obligationId: string, item: ObligationAnswer): string {
  const further = furtherLocatorsOf(item);
  const rows = answerRowsOf(item);
  const hashed: unknown[] = [obligationId, item.status, item.locator ?? ''];
  if (further.length > 0) hashed.push(further);
  if (rows !== undefined && rows.length > 0) {
    if (further.length === 0) hashed.push([]);
    hashed.push(rows);
  }
  return shortDigest(JSON.stringify(hashed), 16);
}

/** The hash of an excerpt's bytes — what tells a fix in the work from the same work. */
export function excerptDigest(excerpt: string): string {
  return shortDigest(excerpt, 16);
}

// The slice of `AnswersObligations` (`obligations.ts`) the judged answers are read through.
export interface JudgedAnswering<TPayload, TGateCtx> {
  answersOf(payload: TPayload): readonly DocumentConformance[];
  contextOf(ctx: TGateCtx): { answers: DocumentConformanceGateContext };
}

/**
 * Every `must` obligation the payload answers `holds` with a locator, whose evidence names a place
 * (`mustHolds`), in row and item order, read against the ledger the run was delivered; `[]`
 * without one. The contract's own adapters run here, and one that throws is thrown on: the judge
 * check fails closed on it (run-logging 2.4) — an answer it cannot read is never let through
 * unjudged.
 */
export function readJudgedAnswers<TPayload, TGateCtx>(
  answering: JudgedAnswering<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
): JudgedAnswer[] {
  const ledger = doerLedgerOf(answering.contextOf(gateContext).answers);
  if (ledger === null) return [];
  const obligations = new Map(ledger.obligations.map((obligation) => [obligation.id, obligation]));
  return answering.answersOf(payload).flatMap((row) => mustHolds(row, obligations));
}

/**
 * `readJudgedAnswers` for what reports on a delivery (its validation summary, its audit): an
 * adapter that throws costs the report its answers, never the run its delivery — logged with the
 * error. The judge check itself reads `readJudgedAnswers` and fails closed.
 */
export function judgedAnswersOf<TPayload, TGateCtx>(
  answering: JudgedAnswering<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
): JudgedAnswer[] {
  try {
    return readJudgedAnswers(answering, payload, gateContext);
  } catch (error) {
    getLogger().warn({ err: error }, 'obligation_judge.answers_unread_for_report');
    return [];
  }
}

// A row's `must` items answered `holds` with a locator, whose evidence names a place — a file, a
// line, a quote, a test. Evidence `none` names none: a stray locator on it is never checked at the
// gate, so the judge does not read it either (one-citation-reader-and-shared-helpers 4.3, D2i).
function mustHolds(
  row: DocumentConformance,
  obligations: ReadonlyMap<string, Obligation>,
): JudgedAnswer[] {
  if (row.status !== 'holds') return [];
  return (row.items ?? []).flatMap((item) => {
    const obligation = obligations.get(`${row.documentId}#${String(item.n)}`);
    const locator = item.locator?.trim();
    if (
      obligation?.level !== 'must' ||
      obligation.evidence === 'none' ||
      item.status !== 'holds' ||
      locator === undefined ||
      locator === ''
    ) {
      return [];
    }
    return [
      {
        obligation,
        item: { ...item, locator },
        workDigest: answerDigest(obligation.id, item),
      },
    ];
  });
}

// ── Reading the record ───────────────────────────────────────────────────────

/** The latest entry on one obligation, or undefined. */
export function latestResult(
  record: ValidationRecord,
  obligationId: string,
): JudgedEntry | undefined {
  return record.judge.results.findLast((entry) => entry.obligationId === obligationId);
}

/**
 * The number the next round takes: one past every round the record names — its own rounds, and
 * the calls and replies a revise carried (whose rounds were its base's) — so a round of this run
 * never shares a number with a carried call. Without a carry: one past its rounds.
 */
export function nextJudgeRound(record: ValidationRecord): number {
  const named = [
    ...record.judge.rounds.map((round) => round.round),
    ...record.judge.results.map((entry) => entry.round),
    ...record.judge.replies.map((reply) => reply.round),
  ];
  return Math.max(0, ...named) + 1;
}

/**
 * Rounds that asked the judge at least once — what the delivery reports (`deliveredValidation`).
 * No round cap counts it: there is none. What bounds the judge in a run is its follow-up bound,
 * `maxFollowUps` as for every fix-up check (one-citation-reader-and-shared-helpers 1.3) — a finding
 * past it is not sent and its calls are recorded `dropped` — and the step's own time.
 */
export function judgeRoundsAsked(record: ValidationRecord): number {
  return record.judge.rounds.filter((round) => round.calls > 0).length;
}

/**
 * Rounds of this run in which the judge's disputes went back to the doer — what the dispute
 * allowance counts (developer-loop-speed-and-judge-convergence 1.1): a round of the record's own
 * with a `contradicts` / `unsupported` it made. A call a bound or the allowance dropped is
 * `dropped`, never counted; a call a revise carried was its base's (`carriedFrom`). Read off the
 * record on the draft, so a run resumed after a restart counts the rounds it already sent.
 */
export function judgeDisputeRoundsSent(record: ValidationRecord): number {
  const own = new Set(record.judge.rounds.map((round) => round.round));
  const disputed = new Set(
    record.judge.results
      .filter(
        (entry) =>
          entry.carriedFrom === undefined &&
          own.has(entry.round) &&
          (entry.result === 'contradicts' || entry.result === 'unsupported'),
      )
      .map((entry) => entry.round),
  );
  return disputed.size;
}

export function judgeCallsMade(record: ValidationRecord): number {
  return record.judge.rounds.reduce((sum, round) => sum + round.calls, 0);
}

/** Whether the doer already replied to that round's call on that obligation. */
export function hasReply(record: ValidationRecord, obligationId: string, round: number): boolean {
  return record.judge.replies.some(
    (reply) => reply.obligationId === obligationId && reply.round === round,
  );
}

/** A call the doer was, or would have been, told about. */
export function isProblemCall(entry: JudgedEntry): boolean {
  return (
    entry.result === 'contradicts' ||
    entry.result === 'unsupported' ||
    (entry.result === 'dropped' && entry.call !== undefined)
  );
}

// ── Changing the record (pure) ───────────────────────────────────────────────

export function withRound(record: ValidationRecord, round: JudgeRound): ValidationRecord {
  return { ...record, judge: { ...record.judge, rounds: [...record.judge.rounds, round] } };
}

export function withResults(
  record: ValidationRecord,
  results: readonly JudgedEntry[],
): ValidationRecord {
  if (results.length === 0) return record;
  return { ...record, judge: { ...record.judge, results: [...record.judge.results, ...results] } };
}

export function withRoundFinished(
  record: ValidationRecord,
  roundNumber: number,
  at: string,
): ValidationRecord {
  return {
    ...record,
    judge: {
      ...record.judge,
      rounds: record.judge.rounds.map((round) =>
        round.round === roundNumber && round.finishedAt === undefined
          ? { ...round, finishedAt: at }
          : round,
      ),
    },
  };
}

export function withReplies(
  record: ValidationRecord,
  replies: ValidationRecord['judge']['replies'],
): ValidationRecord {
  if (replies.length === 0) return record;
  return { ...record, judge: { ...record.judge, replies: [...record.judge.replies, ...replies] } };
}

/** The round's finding was told to the doer. */
export function withExchangeSent(record: ValidationRecord, roundNumber: number): ValidationRecord {
  return {
    ...record,
    judge: {
      ...record.judge,
      rounds: record.judge.rounds.map((round) =>
        round.round === roundNumber ? { ...round, exchange: 'sent' as const } : round,
      ),
    },
  };
}

/**
 * The round's finding never reached the doer: a bound dropped it. Its `contradicts` /
 * `unsupported` calls become `dropped`, the call kept, the bound as the reason.
 */
export function withExchangeDropped(
  record: ValidationRecord,
  roundNumber: number,
  bound: FollowUpBoundKind,
): ValidationRecord {
  return {
    ...record,
    judge: {
      ...record.judge,
      rounds: record.judge.rounds.map((round) =>
        round.round === roundNumber ? { ...round, exchange: 'dropped' as const } : round,
      ),
      results: record.judge.results.map((entry) =>
        entry.round === roundNumber &&
        (entry.result === 'contradicts' || entry.result === 'unsupported')
          ? { ...entry, result: 'dropped' as const, call: entry.result, reason: bound }
          : entry,
      ),
    },
  };
}

export function withReadyQuestions(
  record: ValidationRecord,
  questions: readonly IssuedQuestionEntry[],
  at: string,
): ValidationRecord {
  return {
    ...record,
    readyCheck: [...record.readyCheck, { issuedAt: at, questions: [...questions] }],
  };
}

/** One more run of a document's allowlisted script. */
export function withDocumentCheck(
  record: ValidationRecord,
  entry: DocumentCheckEntry,
): ValidationRecord {
  return { ...record, documentChecks: [...(record.documentChecks ?? []), entry] };
}

/** One more run of the repository's checks. */
export function withRepoCheck(record: ValidationRecord, entry: RepoCheckEntry): ValidationRecord {
  return { ...record, repoChecks: [...(record.repoChecks ?? []), entry] };
}

/** An execution failure is a saved fact, never a successful check or a repair instruction. */
export function withCompletionUnavailable(
  record: ValidationRecord,
  entry: CompletionUnavailable,
): ValidationRecord {
  return { ...record, completionUnavailable: [...(record.completionUnavailable ?? []), entry] };
}

/** One more verdict on a claim (3.1): it is that claim's standing verdict from now on. */
export function withClaimVerdict(
  record: ValidationRecord,
  entry: ClaimVerdictEntry,
): ValidationRecord {
  return { ...record, claimVerdicts: [...(record.claimVerdicts ?? []), entry] };
}

/** Several verdicts at once, in order; the record as it was for none. */
export function withClaimVerdicts(
  record: ValidationRecord,
  entries: readonly ClaimVerdictEntry[],
): ValidationRecord {
  return entries.reduce((next, entry) => withClaimVerdict(next, entry), record);
}

/**
 * What became of a claim round's finding (3.4): `sent` — the doer was told; `dropped` — a
 * follow-up bound kept it from the doer. Marks that round's verdicts.
 */
export function withClaimExchange(
  record: ValidationRecord,
  round: number,
  exchange: 'sent' | 'dropped',
): ValidationRecord {
  if (record.claimVerdicts === undefined) return record;
  return {
    ...record,
    claimVerdicts: record.claimVerdicts.map((entry) =>
      entry.round === round && entry.carriedFrom === undefined ? { ...entry, exchange } : entry,
    ),
  };
}

/** The standing verdict on one claim id; undefined when none was given. */
export function standingClaimVerdict(
  record: ValidationRecord,
  claimId: string,
): ClaimVerdictEntry | undefined {
  return latestVerdictOf(record.claimVerdicts ?? [], claimId);
}

/** The number the next claim round takes: one past every round the record's verdicts name. */
export function nextClaimRound(record: ValidationRecord): number {
  return Math.max(0, ...(record.claimVerdicts ?? []).map((entry) => entry.round)) + 1;
}

/** The latest run of a document's script on that work revision; undefined when none. */
export function documentCheckOn(
  entries: readonly DocumentCheckEntry[],
  documentId: string,
  script: string,
  revision: string,
): DocumentCheckEntry | undefined {
  return entries.findLast(
    (entry) =>
      entry.documentId === documentId && entry.script === script && entry.revision === revision,
  );
}

export function withDroppedFollowUp(
  record: ValidationRecord,
  dropped: DroppedFollowUp,
): ValidationRecord {
  return { ...record, droppedFollowUps: [...record.droppedFollowUps, dropped] };
}

/**
 * Every round that never finished, closed: each answer it asked about and has no result in it
 * becomes `not_checked` (`interrupted`). What a delivery after a restart is handed — an exchange
 * the worker died in the middle of is never left open, and never read as a pass. `changed`: there
 * was one.
 */
export function closeUnfinishedRounds(
  record: ValidationRecord,
  at: string,
): { record: ValidationRecord; changed: boolean } {
  const open = record.judge.rounds.filter((round) => round.finishedAt === undefined);
  if (open.length === 0) return { record, changed: false };
  let next = record;
  for (const round of open) {
    const answered = new Set(
      next.judge.results
        .filter((entry) => entry.round === round.round)
        .map((entry) => entry.obligationId),
    );
    next = withResults(
      next,
      round.asked
        .filter((asked) => !answered.has(asked.obligationId))
        .map((asked) => ({
          ...asked,
          round: round.round,
          result: 'not_checked' as const,
          reason: 'interrupted',
          at,
        })),
    );
    next = withRoundFinished(next, round.round, at);
  }
  return { record: next, changed: true };
}

// ── A revise's seed ──────────────────────────────────────────────────────────

// The run a seed is rebound to, and the delivery it is carried from.
export interface ValidationSeedRun {
  activityRecordId: string | null;
  // The base delivery's activity record id (`ReviseBase.baseRecordId`).
  from: string;
}

/**
 * A revise run's validation record seeded from its base's (obligation-list-review-and-scoped-
 * revision 3.3): per obligation, the base's latest call — a judgement, never a `not_checked` —
 * kept as it was made (round, digests, `at`) and marked `carriedFrom` (the delivery whose run made
 * it, kept through a chain of revises), with the replies to those calls; rebound to this run.
 * The base run's own rounds, ready turns, dropped follow-ups and script runs are not carried: they
 * happened in that run. Undefined when the base kept no record, or one that does not parse.
 *
 * What it keeps is only a judgement the judge check can reuse (`needsJudging`): an answer whose
 * digest or cited bytes changed is judged again, whatever the seed says — fail closed.
 */
export function seededValidationRecord(
  base: unknown,
  run: ValidationSeedRun,
): ValidationRecord | undefined {
  const record = parseValidationRecord(base);
  if (record === undefined) return undefined;
  const results = record.judge.results;
  const latest = new Map(results.map((entry, index) => [entry.obligationId, index]));
  const carried = results
    .filter(
      (entry, index) => latest.get(entry.obligationId) === index && entry.result !== 'not_checked',
    )
    .map((entry) => ({ ...entry, carriedFrom: entry.carriedFrom ?? run.from }));
  const calls = new Set(carried.map((entry) => roundKey(entry.obligationId, entry.round)));
  const replies = record.judge.replies
    .filter((reply) => calls.has(roundKey(reply.obligationId, reply.round)))
    .map((reply) => ({ ...reply, carriedFrom: reply.carriedFrom ?? run.from }));
  const claimVerdicts = carriedClaimVerdicts(record, run.from);
  return {
    ...emptyValidationRecord(run.activityRecordId),
    judge: { rounds: [], results: carried, replies },
    ...(claimVerdicts.length > 0 && { claimVerdicts }),
  };
}

// The base's standing verdict on each claim (verified-review-cycle 3.1), carried as it was decided
// and marked `carriedFrom`. What the base's run told its doer is its own: the exchange is not
// carried, so a refutation that still stands is told to the revise once. A carried verdict is
// reused only where `needsVerifying` finds its inputs unchanged — a changed claim, or a changed
// file it read, is verified again (fail closed).
function carriedClaimVerdicts(record: ValidationRecord, from: string): ClaimVerdictEntry[] {
  const entries = record.claimVerdicts ?? [];
  const ids = [...new Set(entries.map((entry) => entry.claimId))];
  return ids.flatMap((id) => {
    const standing = latestVerdictOf(entries, id);
    if (standing === undefined) return [];
    return [
      {
        ...wireClaimVerdict(standing),
        round: standing.round,
        at: standing.at,
        carriedFrom: standing.carriedFrom ?? from,
      },
    ];
  });
}

function roundKey(obligationId: string, round: number): string {
  return `${obligationId}\u0000${String(round)}`;
}

// The revise a draft is seeded for: its base and the base's record (`ReviseBase`, read
// structurally).
export interface ValidationSeedBase {
  baseRecordId: string;
  baseValidationRecord?: unknown;
}

/**
 * Seeds a revise run's draft from its base (3.3), after the draft was hydrated: only when the
 * draft keeps no record of its own — a retry of the run, or one that resumed, keeps the record it
 * wrote. Nothing for a run that is not a revise, a base with no record, or a state that keeps
 * none. True when it seeded.
 */
export function seedReviseValidation(
  state: ValidationRecordHolder,
  revise: ValidationSeedBase | undefined,
  activityRecordId: string | null,
): boolean {
  if (revise === undefined || state.recordValidationRecord === undefined) return false;
  if (state.validationRecord?.() !== undefined) return false;
  const seeded = seededValidationRecord(revise.baseValidationRecord, {
    activityRecordId,
    from: revise.baseRecordId,
  });
  if (seeded === undefined) return false;
  state.recordValidationRecord(seeded);
  return true;
}

// ── The record on the draft ──────────────────────────────────────────────────

// What a check and the host change the record through. `read` is what the record holds now;
// `update` applies a change AT ONCE — the next `read` sees it, before anything is written — and
// then persists it on the draft, in order. A write that fails is reported, never thrown: the
// record of a run is never what fails it.
export interface ValidationRecordStore {
  read(): ValidationRecord;
  update(change: (record: ValidationRecord) => ValidationRecord): Promise<void>;
}

// What a draft offers the store — `DraftStateView`'s two optional methods.
export interface ValidationRecordHolder {
  recordValidationRecord?(record: ValidationRecord): void;
  validationRecord?(): ValidationRecord | undefined;
}

export interface ValidationRecordStoreInput {
  activityRecordId: string | null;
  // Where the record is kept between writes: the draft (`DraftState`, `DraftStateView`). A state
  // that keeps none (a contract with its own state class) — the store keeps it in memory.
  state: ValidationRecordHolder;
  // Writes the record's key onto the persisted draft. Absent: nothing is persisted.
  persist?: (patch: Record<string, unknown>) => Promise<void>;
  onPersistFailed?: (error: unknown) => void;
}

export function createValidationRecordStore(
  input: ValidationRecordStoreInput,
): ValidationRecordStore {
  const { state, persist, onPersistFailed } = input;
  let memory: ValidationRecord | undefined;
  let writes: Promise<void> = Promise.resolve();
  const read = (): ValidationRecord =>
    state.validationRecord?.() ?? memory ?? emptyValidationRecord(input.activityRecordId);
  return {
    read,
    update(change) {
      const next = change(read());
      memory = next;
      state.recordValidationRecord?.(next);
      if (persist === undefined) return writes;
      writes = writes.then(async () => {
        try {
          await persist({ [VALIDATION_RECORD_KEY]: next });
        } catch (error) {
          // Logged here whatever the host passes (run-logging 6.4): a host that gives no
          // `onPersistFailed` (ACP, dsh, Codex) would otherwise lose the write in silence. The
          // record stays in memory and on the draft; the write is never thrown.
          getLogger().warn({ err: error }, 'validation_record.persist_failed');
          onPersistFailed?.(error);
        }
      });
      return writes;
    },
  };
}

// ── The delivery's summary ───────────────────────────────────────────────────

// The judge's latest call on one delivered answer — the doer's reply beside it, never mixed in.
export interface DeliveredJudgement {
  obligationId: string;
  documentId: string;
  level: Obligation['level'];
  locator: string;
  // Its further citations, when it gives any (3.3).
  locators?: string[];
  workDigest: string;
  result: JudgeResult;
  call?: JudgedEntry['call'];
  sentence?: string;
  quote?: string;
  model?: string;
  family?: string;
  round?: number;
  reason?: string;
  // The doer's `judgeReply` on the delivered item.
  reply?: string;
  // The call was carried from this delivery's run (a revise, 3.3) — judged there, on this answer.
  carriedFrom?: string;
}

export interface DeliveredValidation {
  version: 1;
  // Present for a contract the judge reads, or once any round ran.
  judge?: {
    rounds: number;
    calls: number;
    answers: DeliveredJudgement[];
  };
  // The ready-for-review turns sent, with what they asked.
  readyCheck: ValidationRecord['readyCheck'];
  // Follow-ups a bound kept from the run, by check.
  droppedFollowUps: ValidationRecord['droppedFollowUps'];
}

/**
 * The summary a delivery carries: per answer the judge reads, its latest entry ON THAT ANSWER
 * (same work digest) — an answer the judge never saw is `not_checked` (`not_judged`), and an
 * earlier answer's call is not trusted for it. `judgeOn`: the contract takes the judge.
 */
export function deliveredValidation(
  record: ValidationRecord,
  answers: readonly JudgedAnswer[],
): DeliveredValidation {
  // The obligation judge is retired (verified-review-cycle 11.4): a summary reports on it only for
  // a record that holds its rounds — one kept from before, or a revise seeded from such a base.
  const judged = record.judge.rounds.length > 0;
  return {
    version: 1,
    ...(judged && {
      judge: {
        rounds: judgeRoundsAsked(record),
        calls: judgeCallsMade(record),
        answers: answers.map((answer) => deliveredJudgementOf(record, answer)),
      },
    }),
    readyCheck: record.readyCheck,
    droppedFollowUps: record.droppedFollowUps,
  };
}

function deliveredJudgementOf(record: ValidationRecord, answer: JudgedAnswer): DeliveredJudgement {
  const { obligation, item, workDigest } = answer;
  const base = {
    obligationId: obligation.id,
    documentId: obligation.documentId,
    level: obligation.level,
    locator: item.locator,
    ...(furtherLocatorsOf(item).length > 0 && { locators: furtherLocatorsOf(item) }),
    workDigest,
    ...(item.judgeReply !== undefined && { reply: item.judgeReply }),
  };
  const entry = record.judge.results.findLast(
    (candidate) => candidate.obligationId === obligation.id && candidate.workDigest === workDigest,
  );
  if (entry === undefined) return { ...base, result: 'not_checked', reason: 'not_judged' };
  return {
    ...base,
    result: entry.result,
    round: entry.round,
    ...(entry.call !== undefined && { call: entry.call }),
    ...(entry.sentence !== undefined && { sentence: entry.sentence }),
    ...(entry.quote !== undefined && { quote: entry.quote }),
    ...(entry.model !== undefined && { model: entry.model }),
    ...(entry.family !== undefined && { family: entry.family }),
    ...(entry.reason !== undefined && { reason: entry.reason }),
    ...(entry.carriedFrom !== undefined && { carriedFrom: entry.carriedFrom }),
  };
}

// ── The delivery's claim verdicts ────────────────────────────────────────────

// Why a delivered claim has no verdict of its own (3.2's invariant: every delivered claim has a
// current verdict — one with none is delivered `undeterminable`, saying so, never left out).
export const CLAIM_NOT_VERIFIED = 'not_verified';

/**
 * The verdict record a delivery carries (`claimVerdicts`, beside `validation`): per claim the
 * payload states, in its order, the standing verdict ON THAT CLAIM — the same claim (`claimDigest`)
 * with the same counter-evidence — without the record's own fields. A claim the record holds no
 * such verdict for (none ran: no workspace, a panel member's run, a claim changed after the last
 * check) is `undeterminable`, `not_verified`: the invariant holds by construction, and nothing is
 * read as a pass. The files' contents are not read again here: the check verified the last
 * accepted submit at its turn end, at the runner's bound too.
 */
export function deliveredClaimVerdicts(
  record: ValidationRecord | undefined,
  claims: readonly Claim[],
): ClaimVerdict[] {
  const entries = record?.claimVerdicts ?? [];
  return claims.map((claim) => {
    const digest = claimDigest(claim);
    const counter = normalisedCounterEvidence(claim.counterEvidence);
    const standing = latestVerdictOf(entries, claim.id);
    if (
      standing?.claimDigest === digest &&
      sameList(normalisedCounterEvidence(standing.counterEvidence), counter)
    ) {
      return wireClaimVerdict(standing);
    }
    return {
      claimId: claim.id,
      verdict: 'undeterminable',
      evidence: [],
      method: 'reading',
      verifier: null,
      inputsDigest: claimInputsDigest({ claim, reads: [], counterEvidence: counter }),
      claimDigest: digest,
      reads: [],
      ...(counter.length > 0 && { counterEvidence: counter }),
      reason: CLAIM_NOT_VERIFIED,
    };
  });
}

/** A recorded verdict as the wire carries it: the record's own fields left off (the wire schema
 * strips what it does not name). */
export function wireClaimVerdict(entry: ClaimVerdictEntry): ClaimVerdict {
  return claimVerdictSchema.parse(entry);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b.at(index));
}
