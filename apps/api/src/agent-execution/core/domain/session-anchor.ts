// What resuming a session needs, and when a drive may (_plans/mvp-rework/01-session-resume.md,
// Decisions 2 and 3). A session is the thing that lasts; a process only drives it. Its ANCHOR is
// the provider's session id plus the tuple it ran on, kept per session key in `hosted_sessions`.
//
//   - the seat: where a headless step's session sits in a change request — its key comes from it
//     (`stepSessionKey`); a run with no workflow step id has no seat and never resumes
//   - the end reasons: how the last drive ended, written by its driver; `resumableAfter` says
//     whether the next drive resumes (Decision 3's table)
//   - the tuple: agent, harness, REQUESTED model and cwd must match, and a look-only copy is never
//     resumed; a row from before the tuple existed (all null) resumes as it always did
//   - `decideResume`: the one place those rules meet, answering a provider id or why not

import type { TokenUsage } from './agent.js';
import { stepSessionKey } from './session-key.js';
import type { SessionSeat } from './session-seat.js';

export type { RoundSessions, SessionSeat } from './session-seat.js';

// The seat of a run, or null when the run has no workflow step id — `runStepId` would then fall
// back to the per-attempt record id, which no later attempt shares, so such a run never resumes.
export function seatOf(input: {
  readonly changeRequestId: string;
  // The workflow's own step id (`ExecuteActivityInput.stepId`); undefined outside a workflow step.
  readonly workflowStepId: string | undefined;
  // `runStepId(input, recordId)` for the run.
  readonly runStepId: string;
  readonly phaseId: string | null;
  readonly cycle: number | null;
  readonly activityType: string;
  readonly member: string | null;
  // The run (`ExecuteActivityInput.run`); absent on a call from before run history.
  readonly run?: number | undefined;
}): SessionSeat | null {
  if (input.workflowStepId === undefined || input.workflowStepId === '') return null;
  return {
    changeRequestId: input.changeRequestId,
    stepId: input.runStepId,
    phaseId: input.phaseId,
    cycle: input.cycle,
    activityType: input.activityType,
    member: input.member,
    ...(input.run !== undefined && { run: input.run }),
  };
}

export function seatSessionKey(seat: SessionSeat): string {
  return stepSessionKey(seat);
}

// How the last drive of a session ended (Decision 3).
export const SESSION_END_REASONS = [
  // A hosted idle reclaim or a failed relay.
  'idle',
  // A worker or api shutdown, a heartbeat timeout, a lost lease.
  'interrupted',
  // Interrupted after Rogo's tools accepted a submission.
  'interrupted_submitted',
  // A turn or budget cap, a rejected-submit loop, a stop for no progress, a provider or harness
  // failure.
  'failed',
  // The model delivered (the step may still re-run after a post-run failure, fresh).
  'delivered',
  // A Cancel, a Redo, a panel cancel.
  'cancelled',
  // A person stepped in (04).
  'stepped_in',
  // The run asked the person and ended its attempt there (05-asking-the-person): the answer
  // resumes it.
  'asked',
  'budget_continuation',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

export function isSessionEndReason(value: string): value is SessionEndReason {
  return (SESSION_END_REASONS as readonly string[]).includes(value);
}

const RESUMABLE: ReadonlySet<SessionEndReason> = new Set([
  'idle',
  'interrupted',
  'interrupted_submitted',
  'stepped_in',
  'asked',
  'budget_continuation',
]);

// Whether the next drive resumes after the last one ended this way. `null` — no end written — is
// a drive that died before it could write one (a hard death), or a hosted row from before end
// reasons existed: both resume.
export function resumableAfter(endReason: SessionEndReason | null): boolean {
  return endReason === null || RESUMABLE.has(endReason);
}

// The tuple an anchor ran on: the link that actually ran, with the model the agent ASKED for (not
// the entry that answered), so a run that failed over still resumes on its agent's model.
export interface SessionTuple {
  readonly agentId: string | null;
  readonly harness: string | null;
  readonly model: string | null;
  readonly cwd: string | null;
  readonly lookOnly: boolean;
}

export type TupleCheck =
  | { readonly matches: true }
  | { readonly matches: false; readonly reason: 'tuple_mismatch' | 'look_only' };

function isLegacyTuple(tuple: SessionTuple): boolean {
  return (
    tuple.agentId === null && tuple.harness === null && tuple.model === null && tuple.cwd === null
  );
}

// Whether a drive asking for `wanted` may resume a session anchored on `anchored`. A look-only
// (`checked`) run works in a throwaway copy: it is never resumed. A row with no tuple at all (a
// hosted row from before 01) resumes, and the open fills the tuple in.
export function matchesTuple(
  anchored: SessionTuple,
  wanted: Omit<SessionTuple, 'lookOnly'>,
): TupleCheck {
  if (anchored.lookOnly) return { matches: false, reason: 'look_only' };
  if (isLegacyTuple(anchored)) return { matches: true };
  const same =
    anchored.agentId === wanted.agentId &&
    anchored.harness === wanted.harness &&
    anchored.model === wanted.model &&
    anchored.cwd === wanted.cwd;
  return same ? { matches: true } : { matches: false, reason: 'tuple_mismatch' };
}

// What the harness's own cumulative record said when a drive started — for REPORTING only: every
// drive starts with full limits, and its recorded usage is the record's now less this
// (Decision 4).
export interface SessionBaseline {
  readonly usage: TokenUsage | null;
  // dsh: the highest request index the session log held; requests up to it are history.
  readonly maxRequestIndex: number | null;
  // Claude Code: the transcript's saved total (`cost-state.totalCostUSD`). Null: none, or unknown.
  readonly costUsd: number | null;
  readonly contextTokens?: number | null;
}

// Why a drive starts fresh instead of resuming — logged as `session.resume_skipped {reason}`.
export type ResumeSkipReason =
  | 'no_anchor'
  | 'not_resumable'
  | 'tuple_mismatch'
  | 'look_only'
  | 'harness_cannot_resume'
  | 'link_unavailable'
  | 'not_accepted'
  | 'context_window'
  | 'resume_refused';

export interface NextRound {
  readonly contextWindow: number | null;
  readonly contextTokens: number | null;
  readonly lookOnlyCopyKept: boolean;
}

function nextRoundTuple(
  anchored: SessionTuple,
  wanted: Omit<SessionTuple, 'lookOnly'>,
  lookOnlyCopyKept: boolean,
): TupleCheck {
  if (!anchored.lookOnly) return matchesTuple(anchored, wanted);
  const same =
    lookOnlyCopyKept &&
    anchored.agentId === wanted.agentId &&
    anchored.harness === wanted.harness &&
    anchored.model === wanted.model;
  return same ? { matches: true } : { matches: false, reason: 'tuple_mismatch' };
}

function decideNextRound(
  anchor: {
    readonly providerSessionId: string;
    readonly endReason: SessionEndReason | null;
    readonly tuple: SessionTuple;
  },
  wanted: Omit<SessionTuple, 'lookOnly'>,
  round: NextRound,
): ResumeDecision {
  if (anchor.endReason !== 'delivered') return { resume: false, reason: 'not_resumable' };
  const tuple = nextRoundTuple(anchor.tuple, wanted, round.lookOnlyCopyKept);
  if (!tuple.matches) return { resume: false, reason: tuple.reason };
  if (
    round.contextWindow !== null &&
    round.contextTokens !== null &&
    round.contextTokens >= round.contextWindow
  )
    return { resume: false, reason: 'context_window' };
  return { resume: true, providerSessionId: anchor.providerSessionId, endReason: anchor.endReason };
}

export type ResumeDecision =
  | {
      readonly resume: true;
      readonly providerSessionId: string;
      readonly endReason: SessionEndReason | null;
    }
  | { readonly resume: false; readonly reason: ResumeSkipReason };

// The one place Decision 3's rules meet: the anchor (or none), the tuple this drive asks for, and
// whether its harness resumes at all (`HarnessCapabilities.resumes`).
export function decideResume(
  anchor: {
    readonly providerSessionId: string | null;
    readonly endReason: SessionEndReason | null;
    readonly tuple: SessionTuple;
  } | null,
  wanted: Omit<SessionTuple, 'lookOnly'> & { readonly lookOnly: boolean },
  harnessResumes: boolean,
  nextRound?: NextRound,
): ResumeDecision {
  if (anchor?.providerSessionId == null) return { resume: false, reason: 'no_anchor' };
  if (!harnessResumes) return { resume: false, reason: 'harness_cannot_resume' };
  if (nextRound !== undefined)
    return decideNextRound(
      { ...anchor, providerSessionId: anchor.providerSessionId },
      wanted,
      nextRound,
    );
  if (wanted.lookOnly) return { resume: false, reason: 'look_only' };
  if (!resumableAfter(anchor.endReason)) return { resume: false, reason: 'not_resumable' };
  const tuple = matchesTuple(anchor.tuple, wanted);
  if (!tuple.matches) return { resume: false, reason: tuple.reason };
  return { resume: true, providerSessionId: anchor.providerSessionId, endReason: anchor.endReason };
}

export interface SeatLink<H extends string = string> {
  readonly harness: H;
  readonly model: string;
}

export interface SeatRun<H extends string = string> {
  readonly agentId: string;
  readonly cwd: string;
  readonly main: SeatLink<H>;
  readonly fallbacks: readonly SeatLink<H>[];
}

export function seatLinkOf<H extends string>(
  tuple: Pick<SessionTuple, 'harness' | 'model'> | undefined,
  main: SeatLink<H>,
  fallbacks: readonly SeatLink<H>[],
): SeatLink<H> {
  return (
    [main, ...fallbacks].find((l) => l.harness === tuple?.harness && l.model === tuple.model) ??
    main
  );
}

export function decideSeatResume<H extends string>(
  anchor: {
    readonly providerSessionId: string | null;
    readonly endReason: SessionEndReason | null;
    readonly tuple: SessionTuple;
  } | null,
  run: SeatRun<H>,
  resumes: (harness: H) => boolean,
): { readonly link: SeatLink<H>; readonly decision: ResumeDecision } {
  const link = seatLinkOf(anchor?.tuple, run.main, run.fallbacks);
  const wanted = { agentId: run.agentId, ...link, cwd: run.cwd, lookOnly: false };
  return { link, decision: decideResume(anchor, wanted, resumes(link.harness)) };
}

// The first prompt of a RESUMED drive (Decision 3): the session holds the task and the work so
// far, so the drive says only what happened and what to do next — the shape of the failover
// prompt. After an interruption that came once Rogo's tools had accepted a submission, the new
// attempt is a new record that cannot see the old one's: the model submits the same deliverable
// again (one cheap turn), unchanged.
export function continuationPrompt(endReason: SessionEndReason | null): string {
  const why = interruptionOf(endReason);
  const resumed =
    `This session was interrupted (${why}) and resumed. The worktree is as you left it. ` +
    'Carry on from where you stopped.';
  if (endReason !== 'interrupted_submitted') return resumed;
  return (
    `${resumed} You submitted your deliverable before the interruption, and that submission ` +
    'was not kept: submit the same deliverable again, unchanged.'
  );
}

export function nextRoundPrompt(brief: string): string {
  return (
    'This is the next round of the same task, in the session you delivered the last round from. ' +
    'What follows is the current brief: the findings, the answers, the changed work, your ' +
    'instructions and your tools as they are now. Where it differs from what you remember, the ' +
    `brief is right — read the work again before you rely on memory.\n\n${brief}`
  );
}

function interruptionOf(endReason: SessionEndReason | null): string {
  if (endReason === null) return 'the process driving it stopped';
  if (endReason === 'stepped_in') return 'a person stepped in';
  return 'the worker running it stopped';
}
