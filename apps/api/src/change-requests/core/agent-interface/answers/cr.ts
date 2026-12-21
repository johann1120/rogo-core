// The renderers of the five change request answers (_plans/mvp-rework/14-skills-for-my-sessions.md,
// "The seven skills"): `answer_cr_now`, `answer_cr_reviews`, `answer_cr_timing`, `answer_cr_changes`
// and `answer_cr_errors`. Pure: the tool results parsed by their schemas, the context (environment,
// read time, the api's commit, the web's URL) → the block's text. Nothing copies a `says`: the
// state line is built from the cause, the step and an absolute start, so a still change request
// reads the same at any time.

import type {
  CrAuditResult,
  CrCause,
  CrChangesResult,
  CrDocumentsResult,
  CrFacts,
  CrLogsResult,
  CrTimingResult,
  CrTranscriptEntry,
  CrTranscriptResult,
  ExplainCrResult,
  FindCrMatch,
} from '@rogo/api-schemas';
import { EVIDENCE_TEXT_MAX, evidenceExcerpt, groupLogs } from '@rogo/api-schemas';
import { countOf, firstLine, isRecord } from '@rogo/api-schemas/primitives';

import { type AnswerContext, block, crPage, line, minute, NONE, row, took, usd } from './block.js';

// `Developer (phase 1 of 2)`, `Solution architect (cycle 2 of 3)`.
export function stepWords(step: CrFacts['step']): string {
  const parts = [step.label];
  if (step.phase !== null)
    parts.push(`(phase ${String(step.phase.number)} of ${String(step.phase.of)})`);
  if (step.cycle !== null)
    parts.push(`(cycle ${String(step.cycle.number)} of ${String(step.cycle.of)})`);
  return parts.join(' ');
}

const TICKET_WORDS: Readonly<Record<string, string>> = {
  ticket_review: 'a review',
  ticket_task: 'a task',
  ticket_session: 'a hosted session',
  ticket_editor: 'an editor session',
  ticket_ask: 'an answer to the agent’s question',
};

// What holds it, from the cause and the step alone; when it began is the `since` line's.
export function causeWords(cause: CrCause | null, facts: CrFacts): string {
  const at = stepWords(facts.step);
  if (cause === null) return `${facts.state} at ${at}`;
  switch (cause.kind) {
    case 'ticket_review':
    case 'ticket_task':
    case 'ticket_session':
    case 'ticket_editor':
    case 'ticket_ask': {
      return `waits on ${TICKET_WORDS[cause.kind] ?? 'a ticket'} at ${cause.identity.activityType}`;
    }
    case 'draft_ready': {
      return 'a draft ready to start';
    }
    case 'gate_parked': {
      const cycle =
        cause.identity.cycle === null ? '' : ` after cycle ${String(cause.identity.cycle)}`;
      return `parked at ${cause.identity.gateLabel}${cycle}`;
    }
    case 'step_failed': {
      const attempt =
        cause.identity.attempt === null ? '' : ` (attempt ${String(cause.identity.attempt)})`;
      return `failed at ${at}${attempt}`;
    }
    case 'session_capped': {
      return `its session reached its cap at ${at}`;
    }
    case 'base_conflict': {
      return `a merge conflict with its base at ${at}`;
    }
    case 'quiet': {
      return `no progress at ${at}`;
    }
    case 'not_picked_up': {
      return `a step at ${at} no worker has picked up`;
    }
    case 'cannot_replay': {
      return `its workflow cannot replay at ${at}`;
    }
    case 'owner_hold': {
      return `on hold by the product owner since ${cause.identity.heldAt}`;
    }
    case 'after_ended': {
      return `waits on ${String(cause.identity.ended.length)} ended predecessor(s)`;
    }
    case 'paused_long': {
      return `paused at ${at}`;
    }
    case 'stepped_in':
    case 'stepped_in_long': {
      return `a person stepped in at ${at}`;
    }
  }
}

// When the cause began, absolute: the cause's own start where it carries one, else the facts'.
export function causeStart(cause: CrCause | null, facts: CrFacts): string {
  if (cause?.kind === 'quiet') return cause.identity.quietSince;
  if (cause?.kind === 'paused_long') return cause.identity.pausedAt;
  if (cause?.kind === 'session_capped' || cause?.kind === 'base_conflict') {
    return cause.identity.parkedAt;
  }
  return facts.since;
}

// `gate_parked · design_review_l3 · cycle 2`: the cause and what it names.
function waitsOn(cause: CrCause | null): string {
  if (cause === null) return NONE;
  const identity = cause.identity as Record<string, unknown>;
  const parts: string[] = [cause.kind];
  const activity = identity['activityType'];
  if (typeof activity === 'string') parts.push(activity);
  const phase = identity['phase'];
  if (typeof phase === 'number') parts.push(`phase ${String(phase)}`);
  const cycle = identity['cycle'];
  if (typeof cycle === 'number') parts.push(`cycle ${String(cycle)}`);
  return parts.join(' · ');
}

function nextWords(next: CrFacts['nextAction']): string {
  if (next.tool === null) return NONE;
  return next.also.length === 0 ? next.tool : `${next.tool} (also ${next.also.join(', ')})`;
}

// The most of a message's first line an answer shows, where it names no bound of its own.
const LINE_MAX = 200;

// A group as the answers show it: the api's (`groups`, newest first) or one grouped here.
interface LogGroup {
  service: string;
  level: string;
  msg: string;
  errType: string | null;
  errMessage: string | null;
  detail: string | null;
  count: number;
  first: string | null;
  last: string | null;
}

interface ShownGroups {
  groups: LogGroup[];
  // SDK "Activity failed" lines left out: our own line says the same attempt.
  folded: number;
  // Lines the groups stand for, folded ones included.
  lines: number;
  // Groups the api left out past its cap.
  omitted: number;
}

// 3.4 (_plans/cr-diagnosis-finds-the-cause.md): the api's `groups` when it sends them — every
// line it read, not only the `lines` it returned — else `lines` grouped here, as before.
function shownGroups(logs: CrLogsResult): ShownGroups {
  if (logs.groups === undefined) {
    const { groups, folded } = groupLogs(logs.lines);
    return { groups, folded, lines: logs.lines.length, omitted: 0 };
  }
  const folded = logs.groupsFolded ?? 0;
  return {
    groups: logs.groups.map((g) => ({ ...g, msg: g.message })),
    folded,
    lines: logs.groups.reduce((sum, g) => sum + g.count, folded),
    omitted: logs.groupsOmitted ?? 0,
  };
}

// `ApplicationFailure: heartbeat timeout`: a group's error, on one line.
function errWords(g: LogGroup, max: number): string {
  const message = g.errMessage === null ? null : firstLine(g.errMessage, max);
  if (g.errType === null) return message ?? '';
  return message === null ? g.errType : `${g.errType}: ${message}`;
}

// ` ×3` after a message seen more than once.
const times = (count: number): string => (count > 1 ? ` ×${String(count)}` : '');

function problemWords(problem: ExplainCrResult['problem']): string {
  if (problem === null) return NONE;
  const overridable = problem.overridable ? ' (overridable)' : '';
  return `${problem.kind} at ${problem.activityType ?? '?'}${overridable}`;
}

// The most groups the cr-now errors line names; the rest are counted.
const NOW_GROUPS = 5;

function errorsLine(logs: CrLogsResult | null): string {
  if (logs === null) return NONE;
  if (logs.status === 'unavailable') return 'unavailable (cr_logs)';
  const shown = shownGroups(logs);
  if (shown.lines === 0) return 'none (cr_logs)';
  const named = shown.groups.slice(0, NOW_GROUPS).map((g) => {
    const err = errWords(g, 120);
    const said = err === '' ? '' : ` (${err})`;
    return `${g.service} · ${g.msg}${said}${times(g.count)}`;
  });
  const rest = shown.groups.length - named.length + shown.omitted;
  if (rest > 0) named.push(`+${String(rest)} more ${rest === 1 ? 'group' : 'groups'}`);
  return `${String(shown.lines)} lines (cr_logs): ${named.join('; ')}`;
}

function heading(match: FindCrMatch, explained: ExplainCrResult | null): string[] {
  return [
    line(match.displayNumber, explained?.title ?? match.title),
    line('repository', match.repositoryName),
    line('status', explained?.status ?? match.status),
  ];
}

// ── the session's transcript (_plans/cr-live-session-transcript-tool.md, phase 4) ──

// The most transcript entries a block shows; `cr_transcript` reads more.
const SESSION_ENTRIES = 12;

const UNREADABLE: Readonly<Record<NonNullable<CrTranscriptResult['unreadable']>, string>> = {
  no_attempt: 'no agent attempt',
  no_session: 'no session row names its harness and session',
  harness_keeps_none: 'its harness keeps no transcript Rogo reads',
  not_found: 'the transcript file is not there',
};

// `Bash pnpm check` · `result ERROR FAIL …` · `"the text"`: one entry on one row.
function entryWords(entry: CrTranscriptEntry): string {
  const parts: string[] = [];
  if (entry.text !== null) parts.push(`"${firstLine(entry.text, 160)}"`);
  for (const call of entry.toolCalls)
    parts.push(`${call.name} ${firstLine(call.input, 120)}`.trim());
  for (const result of entry.toolResults) {
    parts.push(
      `${result.isError ? 'result ERROR' : 'result'} ${firstLine(result.text, 120)}`.trim(),
    );
  }
  return parts.join(' · ');
}

// Whether a block shows the session: the attempt is running, or the caller asks regardless.
export function showsSession(transcript: CrTranscriptResult | null, always: boolean): boolean {
  return transcript !== null && (always || transcript.running);
}

// One of a system step's own log lines on one row: its minute, its message, and the check it names
// (`name`) — `verification.command.started lint` (_plans/cr-assist-tool-limits.md, 3.2). A line
// that is not JSON shows as it is.
function systemLogRow(raw: string): string {
  let fields: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) fields = parsed;
  } catch {
    // silent-catch-ok: a line that is not JSON is shown as it is.
    fields = null;
  }
  if (fields === null) return row(firstLine(raw, 160));
  const time = fields['time'];
  const at =
    typeof time === 'number' || typeof time === 'string' ? new Date(time).toISOString() : null;
  const words = [fields['msg'], fields['name'], fields['exitCode']]
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map(String)
    .join(' ');
  return row(at === null ? '' : minute(at).slice(11), firstLine(words, 160));
}

// A system step (3.2): no session — its status, and its own newest log lines.
function systemStepLines(
  transcript: CrTranscriptResult,
  system: NonNullable<CrTranscriptResult['system']>,
): string[] {
  const what = [
    transcript.activityType ?? 'attempt',
    transcript.running ? 'running' : 'ended',
    'system step',
    `started ${minute(transcript.startedAt)}`,
    ...(system.completedAt === null ? [] : [`ended ${minute(system.completedAt)}`]),
  ].join(' · ');
  const header = [line('session', `${what} · ${system.status}`)];
  if (system.errorMessage !== null) header.push(line('error', firstLine(system.errorMessage, 160)));
  if (system.logsUnavailable !== null) {
    return [...header, line('log', `not readable: ${system.logsUnavailable}`)];
  }
  const shown = system.logLines.slice(-SESSION_ENTRIES);
  return [
    ...header,
    shown.length === 0 ? line('log', NONE) : `log (newest ${String(shown.length)}):`,
    ...shown.map((raw) => systemLogRow(raw)),
  ];
}

// The `session` line and the newest entries under it; when it cannot be read, the line says why —
// so an answer has nothing to guess what the agent did from. A system step shows its own log lines
// instead (3.2).
export function sessionLines(transcript: CrTranscriptResult): string[] {
  const system = transcript.system ?? null;
  if (system !== null) return systemStepLines(transcript, system);
  const what = [
    transcript.activityType ?? 'attempt',
    transcript.running ? 'running' : 'ended',
    ...(transcript.harness === null ? [] : [transcript.harness]),
    `started ${minute(transcript.startedAt)}`,
  ].join(' · ');
  if (transcript.unreadable !== null) {
    return [
      line('session', `${what} · transcript not readable: ${UNREADABLE[transcript.unreadable]}`),
    ];
  }
  const counts = `${String(transcript.total)} entries, ${String(transcript.toolCalls)} tool calls, ${String(transcript.toolErrors)} errored`;
  const shown = transcript.entries.slice(-SESSION_ENTRIES);
  return [
    line('session', `${what} · last wrote ${minute(transcript.lastAt)} · ${counts}`),
    shown.length === 0 ? line('transcript', NONE) : `transcript (newest ${String(shown.length)}):`,
    ...shown.map((e) => row(minute(e.at).slice(11), e.role, entryWords(e))),
  ];
}

// ── answer_cr_now ──

export interface CrNowReads {
  match: FindCrMatch;
  explained: ExplainCrResult;
  // Read only when the cause is `step_failed` or `quiet`.
  logs: CrLogsResult | null;
  // The latest attempt's session (`cr_transcript`); null when the api does not offer it.
  transcript?: CrTranscriptResult | null;
}

// Whether `answer_cr_now` reads the logs too.
export function crNowReadsLogs(explained: ExplainCrResult): boolean {
  const kind = explained.facts?.cause?.kind;
  return kind === 'step_failed' || kind === 'quiet';
}

type Problem = NonNullable<ExplainCrResult['problem']>;

// 6.4: `application failure at developer (HarnessCrashed): the inner message` — the terminal
// failure's kind, step, type and cause. Null for a problem with no failure evidence (a parked
// gate, or a change request that failed before the evidence was recorded): those keep the text
// they had.
function failureWords(problem: Problem | null): string | null {
  const kind = problem?.failureKind ?? null;
  if (problem === null || kind === null) return null;
  const tags = [problem.failureType, problem.timeoutType].filter((tag) => tag !== null);
  const typed = tags.length === 0 ? '' : ` (${tags.join(', ')})`;
  const reason = problem.reason === null ? '' : `: ${firstLine(problem.reason, LINE_MAX)}`;
  return `${kind} failure at ${problem.activityType ?? 'its last step'}${typed}${reason}`;
}

// The activity the workflow is retrying, and why its last attempt failed; null when none failed.
function retryingWords(workflow: ExplainCrResult['workflow']): string | null {
  const pending = workflow?.pendingActivity ?? null;
  const last = pending?.lastFailure ?? null;
  if (pending === null || last === null) return null;
  return `${pending.activityType} attempt ${String(pending.attempt)} after ${last.failureKind} failure (${last.type}): ${firstLine(last.message, LINE_MAX)}`;
}

// How the failed attempt's run ended (_plans/cr-diagnosis-finds-the-cause.md 2.4):
// `end_turn · 61 turns · 1 submit · $3.70`, then `· failed after the run` when it did. Null when
// the api sent no attempt (an older api, or nothing ran).
function runWords(attempt: ExplainCrResult['attempt']): string | null {
  if (attempt == null) return null;
  const turns = attempt.turns ?? (attempt.turnsRecorded > 0 ? attempt.turnsRecorded : null);
  const n = attempt.submits;
  const rejected =
    attempt.rejectedSubmits > 0 ? ` (${String(attempt.rejectedSubmits)} rejected)` : '';
  return [
    attempt.stopReason ?? 'no stop reason',
    ...(turns === null ? [] : [`${String(turns)} ${turns === 1 ? 'turn' : 'turns'}`]),
    `${String(n)} ${n === 1 ? 'submit' : 'submits'}${rejected}`,
    ...(attempt.costUsd === null ? [] : [usd(attempt.costUsd)]),
    ...(attempt.failedAfterRun ? ['failed after the run'] : []),
  ].join(' · ');
}

// The innermost message of the failed record's cause chain (2.4); null when none was sent.
function causeLine(problem: Problem | null): string | null {
  const inner = problem?.causeChain?.at(-1);
  if (inner === undefined) return null;
  const code = inner.code === undefined ? '' : ` [${inner.code}]`;
  return `${firstLine(inner.message, LINE_MAX)}${code}`;
}

// What the innermost cause was decided on (run-logging-and-error-handling 2.11), under its
// `cause` line: the evidence's first line on the `evidence` line, its next lines indented, the
// whole bounded at 1 KB with a last row saying it was cut — explain_cr's `problem.evidence` has
// it whole. Nothing when the api sent none.
function evidenceLines(problem: Problem | null): string[] {
  const evidence = problem?.evidence ?? null;
  if (evidence === null || evidence.trim() === '') return [];
  const { text, cut } = evidenceExcerpt(evidence);
  const [first = '', ...rest] = text.split('\n');
  return [
    line('evidence', first.trimEnd()),
    ...rest.filter((next) => next.trim() !== '').map((next) => row(next.trimEnd())),
    ...(cut
      ? [
          row(
            `… cut at ${String(EVIDENCE_TEXT_MAX)} of ${String(evidence.length)} characters; explain_cr's problem.evidence has it whole`,
          ),
        ]
      : []),
  ];
}

// The `run`, `cause` and `evidence` lines under `says`, each only when the api sent it.
function attemptLines(explained: ExplainCrResult): string[] {
  const run = runWords(explained.attempt);
  const cause = causeLine(explained.problem);
  return [
    ...(run === null ? [] : [line('run', run)]),
    ...(cause === null ? [] : [line('cause', cause)]),
    ...evidenceLines(explained.problem),
  ];
}

export function renderCrNow(reads: CrNowReads, ctx: AnswerContext): string {
  const { match, explained, logs } = reads;
  const facts = explained.facts;
  const problem = explained.problem;
  const failure = failureWords(problem);
  const body = heading(match, explained);
  if (facts === null) {
    // Not in flight: failed, cancelled or finished long ago.
    let says: string;
    if (problem === null) says = `${explained.status}, not in flight`;
    else if (failure === null)
      says = `${problem.kind} at ${problem.activityType ?? 'its last step'}`;
    else says = `${problem.kind} — ${failure}`;
    body.push(
      line('state', NONE),
      line('since', minute(problem?.at)),
      line('says', says),
      ...attemptLines(explained),
    );
  } else {
    const cause = causeWords(facts.cause, facts);
    body.push(
      line('state', facts.state),
      line('step', stepWords(facts.step)),
      line('since', minute(causeStart(facts.cause, facts))),
      line('says', failure === null ? cause : `${cause} — ${failure}`),
      ...attemptLines(explained),
      line('waits on', waitsOn(facts.cause)),
      line('next', nextWords(facts.nextAction)),
    );
  }
  const retrying = retryingWords(explained.workflow);
  if (retrying !== null) body.push(line('retrying', retrying));
  const transcript = reads.transcript ?? null;
  if (transcript !== null && showsSession(transcript, crNowReadsLogs(explained))) {
    body.push(...sessionLines(transcript));
  }
  body.push(
    line('pr', explained.prUrl ?? NONE),
    line('errors', errorsLine(logs)),
    line('open', crPage(ctx, match.changeRequestId)),
  );
  return block('cr-now', ctx, match.displayNumber, body);
}

// ── answer_cr_reviews ──

export interface CrReviewsReads {
  match: FindCrMatch;
  explained: ExplainCrResult;
  documents: CrDocumentsResult;
  timing: CrTimingResult | null;
}

const isReview = (activityType: string): boolean => activityType.includes('review');

const cycleOfKey = (stepKey: string): string =>
  (stepKey.split('/').at(-1) ?? stepKey).replace('cycle-', 'cycle ');

// `1 submit (0 rejected)`, `2 submits (1 rejected)`.
const submits = (n: number, rejected: number): string =>
  `${countOf(n, 'submit')} (${String(rejected)} rejected)`;

export function renderCrReviews(reads: CrReviewsReads, ctx: AnswerContext): string {
  const { match, explained, documents, timing } = reads;
  const body = heading(match, explained);
  const problem = explained.problem;
  body.push(line('problem', problemWords(problem)), line('reason', problem?.reason ?? NONE));
  const reviewDocs = documents.documents.filter(
    (d) => d.activityType !== null && isReview(d.activityType),
  );
  body.push(reviewDocs.length === 0 ? line('documents', NONE) : 'documents:');
  for (const doc of reviewDocs) {
    body.push(row(doc.activityType ?? '', cycleOfKey(doc.stepKey), doc.path));
  }
  const attempts = (timing?.activities ?? []).filter((a) => isReview(a.activityType));
  body.push(attempts.length === 0 ? line('attempts', NONE) : 'attempts:');
  for (const a of attempts) {
    body.push(
      row(
        a.activityType,
        a.phase === null ? '' : `phase ${String(a.phase)}`,
        `cycle ${String(a.cycle)}`,
        `attempt ${String(a.attempt)}`,
        a.status,
        submits(a.submits, a.rejectedSubmits),
      ),
    );
  }
  body.push(line('open', crPage(ctx, match.changeRequestId)));
  return block('cr-reviews', ctx, match.displayNumber, body);
}

// ── answer_cr_timing ──

export interface CrTimingReads {
  match: FindCrMatch;
  timing: CrTimingResult;
  audit: CrAuditResult | null;
  // The latest attempt's session (`cr_transcript`); shown when it is running.
  transcript?: CrTranscriptResult | null;
}

// The estimated part of the timing's priced total (tokens-and-cost-everywhere 5.5):
// API-equivalent at list price, never charged. 0 when none contributes, or the server predates it.
function estimatedOf(timing: CrTimingResult): number {
  return timing.totals.costEstimatedUsd ?? 0;
}

const ESTIMATED = 'estimated (API-equivalent, list price)';

// `~` and the estimated part where an estimate contributes; nothing where none does.
function costWords(timing: CrTimingResult, audit: CrAuditResult | null): string {
  const estimated = estimatedOf(timing);
  const mark = estimated > 0 ? '~' : '';
  const estimatedNote = estimated > 0 ? `${usd(estimated)} of it ${ESTIMATED}` : '';
  if (audit?.audit.state === 'audited') {
    const cost = audit.audit.audit.cost;
    const notes = [
      estimatedNote,
      cost.unpricedSessions > 0 ? `${String(cost.unpricedSessions)} unpriced` : '',
      cost.subscriptionSessions > 0
        ? `${String(cost.subscriptionSessions)} unpriced on a subscription`
        : '',
    ].filter((note) => note !== '');
    const noted = notes.length === 0 ? '' : `; ${notes.join(', ')}`;
    return `${mark}${usd(cost.costUsd)} (run audit${noted})`;
  }
  if (timing.totals.costUsd === null) return NONE;
  const noted = estimatedNote === '' ? '' : `; ${estimatedNote}`;
  return `${mark}${usd(timing.totals.costUsd)} (timing${noted})`;
}

// One activity's cost cell (tokens-and-cost-everywhere 5.5): `~` where an estimate contributes,
// its known estimated part where it is unpriced; empty where the server sent no split or the
// activity filed no session.
function activityCostWords(activity: CrTimingResult['activities'][number]): string {
  if (activity.costEstimated === null || activity.costEstimated === undefined) return '';
  if (activity.costUsd === null || activity.costUsd === undefined) {
    return activity.costEstimated
      ? `unpriced (≥ ~${usd(activity.costEstimatedUsd ?? 0)} estimated)`
      : 'unpriced';
  }
  return `${activity.costEstimated ? '~' : ''}${usd(activity.costUsd)}`;
}

export function renderCrTiming(reads: CrTimingReads, ctx: AnswerContext): string {
  const { match, timing, audit } = reads;
  const t = timing.totals;
  const transcript = reads.transcript ?? null;
  const session =
    transcript !== null && showsSession(transcript, false) ? sessionLines(transcript) : [];
  const body = [
    ...heading(match, null),
    line(
      'wall',
      `${took(t.wallMs)} (critical path ${took(t.criticalPathMs)}, agent loops ${took(t.agentLoopMs)})`,
    ),
    line('tokens', `${String(t.tokensIn)} in · ${String(t.tokensOut)} out`),
    line('cost', costWords(timing, audit)),
    timing.activities.length === 0 ? line('activities', NONE) : 'activities:',
    ...timing.activities.map((a) =>
      row(
        a.activityType,
        a.phase === null ? '' : `phase ${String(a.phase)}`,
        `cycle ${String(a.cycle)}`,
        `attempt ${String(a.attempt)}`,
        a.status,
        took(a.wallMs),
        `${String(a.turns)} turns`,
        submits(a.submits, a.rejectedSubmits),
        activityCostWords(a),
        a.seeded ? 'seeded' : '',
      ),
    ),
    ...session,
    line(
      'intake',
      timing.intake === null
        ? NONE
        : `${String(timing.intake.number)}: ${String(timing.intake.sessions)} sessions, ${took(timing.intake.wallMs)}`,
    ),
    line('open', crPage(ctx, match.changeRequestId)),
  ];
  return block('cr-timing', ctx, match.displayNumber, body);
}

// ── answer_cr_changes ──

export interface CrChangesReads {
  match: FindCrMatch;
  changes: CrChangesResult;
  explained: ExplainCrResult | null;
}

export function renderCrChanges(reads: CrChangesReads, ctx: AnswerContext): string {
  const { match, changes, explained } = reads;
  const pipeline = changes.files.filter((f) => f.pipeline).length;
  const body = [
    ...heading(match, explained),
    line('pr', explained?.prUrl ?? NONE),
    line(
      'range',
      changes.from === null || changes.to === null ? NONE : `${changes.from}..${changes.to}`,
    ),
    line(
      'files',
      `${String(changes.files.length)} (${String(changes.files.length - pipeline)} code, ${String(pipeline)} pipeline)`,
    ),
    ...changes.files.map((f) =>
      row(
        f.op,
        f.path,
        `+${String(f.additions)} -${String(f.deletions)}`,
        f.pipeline ? '(pipeline)' : '',
      ),
    ),
    line('open', crPage(ctx, match.changeRequestId)),
  ];
  return block('cr-changes', ctx, match.displayNumber, body);
}

// ── answer_cr_errors ──

export interface CrErrorsReads {
  match: FindCrMatch;
  logs: CrLogsResult;
}

function readWords(logs: CrLogsResult, shown: ShownGroups): string {
  if (logs.status === 'unavailable') return 'unavailable';
  const { folded } = shown;
  const cut = logs.status === 'truncated' ? ' (truncated)' : '';
  // 6.3: a failed attempt our interceptor and the SDK both logged is shown once.
  const lines = folded === 1 ? 'line' : 'lines';
  const once =
    folded === 0 ? '' : `; ${String(folded)} SDK "Activity failed" ${lines} shown with its attempt`;
  // The api's groups: a parked attempt's own lines are read at any level, so not all are warn.
  let what = 'warn/error lines';
  if (logs.groups !== undefined) {
    what =
      logs.attemptRecordId == null
        ? 'warn/error lines read'
        : `lines read (warn and worse, and attempt ${logs.attemptRecordId} at any level)`;
  }
  const groupsWord = shown.omitted === 1 ? 'group' : 'groups';
  const omitted =
    shown.omitted === 0 ? '' : `; ${String(shown.omitted)} older ${groupsWord} left out`;
  return `${String(shown.lines)} ${what}${cut}${once}${omitted}`;
}

// A group's row, and under it one example's error message when its lines carry one, else the
// example's own fields.
function groupRows(g: LogGroup): string[] {
  const head = row(
    g.service,
    g.level,
    `×${String(g.count)}`,
    `${minute(g.first)}..${minute(g.last)}`,
    g.msg,
    g.errType === null ? '' : `[${g.errType}]`,
  );
  if (g.errMessage === null) return g.detail === null ? [head] : [head, `    ${g.detail}`];
  const oneLine = g.errMessage
    .split('\n')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' ⏎ ');
  return [head, `    ${firstLine(oneLine, 300)}`];
}

export function renderCrErrors(reads: CrErrorsReads, ctx: AnswerContext): string {
  const { match, logs } = reads;
  const shown = shownGroups(logs);
  const body = [
    ...heading(match, null),
    line('read', readWords(logs, shown)),
    shown.groups.length === 0 ? line('groups', NONE) : 'groups:',
    ...shown.groups.flatMap((g) => groupRows(g)),
    line('open', crPage(ctx, match.changeRequestId)),
  ];
  return block('cr-errors', ctx, match.displayNumber, body);
}
