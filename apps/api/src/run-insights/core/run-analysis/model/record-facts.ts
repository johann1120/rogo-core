// Typed facts of one run record for the analyst (model-step-tools 10.5), in place of a model's
// aggregation scripts and free-text fishing over the record's rows:
//
//   costsBy    the record's money, tokens, wall clock and agent loop grouped by step, model,
//              harness, subscription, trigger or cycle — the run audit's own reads of a session
//              (`sessionFacts`) and an attempt (`attemptWallMs`), so the numbers are `run.numbers`'
//              — with unpriced sessions and discarded work (an attempt a later one replaced) said.
//   rework     the restarts, redos, send-backs, asks, gate refusals and failovers, each with the
//              attempt it cost and what that attempt cost.
//   parts      what a `record` citation may name: the record's part roles, its attempts and its
//              sessions, and the commits a `code` citation may name.
//
// Pure over the record view.

import {
  attemptWallMs,
  numberOf,
  type SessionFacts,
  sessionFacts,
  sum,
  textOf,
  triggerOf,
} from '../checks/record-reads.js';
import type { AttemptView, RecordView } from '../checks/record-view.js';

export const COST_GROUPS = [
  'step',
  'model',
  'harness',
  'subscription',
  'trigger',
  'cycle',
] as const;
export type CostGroup = (typeof COST_GROUPS)[number];

export interface CostRow {
  readonly key: string;
  readonly attempts: number;
  readonly sessions: number;
  readonly costUsd: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly wallMs: number;
  readonly agentLoopMs: number;
  // Sessions with no price: on a billed route a gap in the bill, on a subscription by design.
  readonly unpricedSessions: number;
  readonly unpricedSubscriptionSessions: number;
  // Attempts whose work a later attempt of the same step replaced, and what they cost.
  readonly discarded: { attempts: number; costUsd: number; wallMs: number };
}

export interface CostsBy {
  readonly by: CostGroup;
  readonly rows: readonly CostRow[];
  readonly totals: Omit<CostRow, 'key'>;
}

const round = (value: number): number => Number(value.toFixed(4));

function cycleOf(attempt: AttemptView): string {
  const cycle = numberOf(attempt.trigger, 'cycle');
  return cycle === null ? 'unknown' : String(cycle);
}

// Whether a later attempt of the same step (its step key, or its activity and phase) replaced it.
function discardedAttempts(view: RecordView): Set<string> {
  const lastOf = new Map<string, AttemptView>();
  for (const attempt of view.attempts)
    lastOf.set(attempt.stepKey ?? `${attempt.activityType}:${attempt.phaseId ?? ''}`, attempt);
  const kept = new Set([...lastOf.values()].map((attempt) => attempt.key));
  return new Set(view.attempts.filter((a) => !kept.has(a.key)).map((attempt) => attempt.key));
}

function attemptCost(attempt: AttemptView): number {
  return sum(attempt.sessions.map((row) => sessionFacts(row).costUsd));
}

// The groups one session counts under.
function keysOf(by: CostGroup, attempt: AttemptView, session: SessionFacts | null): string[] {
  if (by === 'step') return [attempt.activityType];
  if (by === 'trigger') return [triggerOf(attempt) ?? 'unknown'];
  if (by === 'cycle') return [cycleOf(attempt)];
  if (session === null || session.route === 'none') return [];
  if (by === 'model') return [session.model ?? 'unknown'];
  if (by === 'harness') return [session.harness ?? 'unknown'];
  return session.subscription === null ? [] : [session.subscription];
}

class Totals {
  attempts = new Set<string>();
  sessions = 0;
  costUsd = 0;
  tokensIn = 0;
  tokensOut = 0;
  wallMs = 0;
  agentLoopMs = 0;
  unpricedSessions = 0;
  unpricedSubscriptionSessions = 0;
  discarded = { attempts: new Set<string>(), costUsd: 0, wallMs: 0 };

  attempt(attempt: AttemptView, discarded: boolean): void {
    if (this.attempts.has(attempt.key)) return;
    this.attempts.add(attempt.key);
    const wall = attemptWallMs(attempt) ?? 0;
    this.wallMs += wall;
    this.agentLoopMs += numberOf(attempt.timing, 'agentLoopMs') ?? 0;
    if (discarded) {
      this.discarded.attempts.add(attempt.key);
      this.discarded.wallMs += wall;
    }
  }

  session(session: SessionFacts, discarded: boolean): void {
    this.sessions += 1;
    this.costUsd += session.costUsd ?? 0;
    this.tokensIn += session.tokensIn;
    this.tokensOut += session.tokensOut;
    if (session.costUsd === null && session.route === 'api_key') this.unpricedSessions += 1;
    if (session.costUsd === null && session.route === 'subscription')
      this.unpricedSubscriptionSessions += 1;
    if (discarded) this.discarded.costUsd += session.costUsd ?? 0;
  }

  row(): Omit<CostRow, 'key'> {
    return {
      attempts: this.attempts.size,
      sessions: this.sessions,
      costUsd: round(this.costUsd),
      tokensIn: this.tokensIn,
      tokensOut: this.tokensOut,
      wallMs: this.wallMs,
      agentLoopMs: this.agentLoopMs,
      unpricedSessions: this.unpricedSessions,
      unpricedSubscriptionSessions: this.unpricedSubscriptionSessions,
      discarded: {
        attempts: this.discarded.attempts.size,
        costUsd: round(this.discarded.costUsd),
        wallMs: this.discarded.wallMs,
      },
    };
  }
}

/** The record's cost, tokens and time grouped by `by`, most costly first, with the run's totals. */
export function costsBy(view: RecordView, by: CostGroup): CostsBy {
  const discarded = discardedAttempts(view);
  const groups = new Map<string, Totals>();
  const totals = new Totals();
  const group = (key: string): Totals => {
    let found = groups.get(key);
    if (found === undefined) {
      found = new Totals();
      groups.set(key, found);
    }
    return found;
  };
  for (const attempt of view.attempts) {
    const gone = discarded.has(attempt.key);
    totals.attempt(attempt, gone);
    const sessions = attempt.sessions.map((row) => sessionFacts(row));
    // An attempt counts its time under the groups of its sessions, or its own (step, trigger,
    // cycle) when it ran none.
    const attemptKeys = new Set(
      sessions.length === 0
        ? keysOf(by, attempt, null)
        : sessions.flatMap((session) => keysOf(by, attempt, session)),
    );
    for (const key of attemptKeys) group(key).attempt(attempt, gone);
    for (const session of sessions) {
      totals.session(session, gone);
      for (const key of keysOf(by, attempt, session)) group(key).session(session, gone);
    }
  }
  const rows = [...groups]
    .map(([key, totalsOf]) => ({ key, ...totalsOf.row() }))
    .toSorted((a, b) => b.costUsd - a.costUsd || b.wallMs - a.wallMs || a.key.localeCompare(b.key));
  return { by, rows, totals: totals.row() };
}

export type ReworkKind =
  | 'retry'
  | 'send_back'
  | 'redo'
  | 'ask'
  | 'gate_refusal'
  | 'failover'
  | 'discarded';

export interface ReworkItem {
  readonly kind: ReworkKind;
  // The attempt it cost (`<activityRecordId>#<n>`); null for a redo or an ask not tied to one.
  readonly attempt: string | null;
  readonly activityType: string | null;
  readonly costUsd: number | null;
  readonly wallMs: number | null;
  readonly detail: string;
}

export interface Rework {
  readonly items: readonly ReworkItem[];
  readonly counts: Readonly<Partial<Record<ReworkKind, number>>>;
}

function rejectionText(rejection: unknown): string {
  if (typeof rejection === 'string') return rejection.slice(0, 300);
  if (typeof rejection === 'object' && rejection !== null) {
    const fields = new Map<string, unknown>(Object.entries(rejection as Record<string, unknown>));
    const reason = fields.get('reason') ?? fields.get('message') ?? fields.get('code');
    if (typeof reason === 'string') return reason.slice(0, 300);
  }
  return JSON.stringify(rejection).slice(0, 300);
}

// Why an attempt ran again, when it did: a send-back, or a retry or resume of the same step.
function rerunOf(attempt: AttemptView): Pick<ReworkItem, 'kind' | 'detail'> | null {
  const trigger = triggerOf(attempt);
  if (trigger === 'send_back')
    return { kind: 'send_back', detail: `sent back (cycle ${cycleOf(attempt)})` };
  if (attempt.attemptNumber <= 1 && trigger !== 'resume') return null;
  const how = trigger === null ? '' : `, ${trigger}`;
  return { kind: 'retry', detail: `attempt ${String(attempt.attemptNumber)}${how}` };
}

function discardedDetail(attempt: AttemptView): string {
  const error = attempt.errorMessage === null ? '' : ` (${attempt.errorMessage.slice(0, 200)})`;
  return `${attempt.status}: a later attempt of the step replaced it${error}`;
}

function failoverDetail(session: SessionFacts): string {
  const from = session.failedOverFrom === null ? null : textOf(session.failedOverFrom, 'harness');
  return `failed over from ${from ?? 'a link'} to ${session.harness ?? 'another'}`;
}

// One attempt's rework: its rerun, whether it was replaced, its refused submits, its failovers.
function attemptRework(attempt: AttemptView, replaced: boolean): ReworkItem[] {
  const at = {
    attempt: attempt.key,
    activityType: attempt.activityType,
    costUsd: round(attemptCost(attempt)),
    wallMs: attemptWallMs(attempt),
  };
  const rerun = rerunOf(attempt);
  return [
    ...(rerun === null ? [] : [{ ...at, ...rerun }]),
    ...(replaced ? [{ ...at, kind: 'discarded' as const, detail: discardedDetail(attempt) }] : []),
    ...(attempt.submitRejections ?? []).map((rejection) => ({
      ...at,
      kind: 'gate_refusal' as const,
      detail: rejectionText(rejection),
    })),
    ...attempt.sessions
      .map((row) => sessionFacts(row))
      .filter((session) => session.failedOverFrom !== null)
      .map((session) => ({ ...at, kind: 'failover' as const, detail: failoverDetail(session) })),
  ];
}

/** The record's rework: what ran again, was sent back, asked, refused or failed over, and its cost. */
export function rework(view: RecordView): Rework {
  const discarded = discardedAttempts(view);
  const items: ReworkItem[] = view.attempts.flatMap((attempt) =>
    attemptRework(attempt, discarded.has(attempt.key)),
  );
  for (const redo of view.redos)
    items.push({
      kind: 'redo',
      attempt: null,
      activityType: textOf(redo, 'activityType') ?? textOf(redo, 'fromActivityType'),
      costUsd: null,
      wallMs: null,
      detail: textOf(redo, 'reason') ?? textOf(redo, 'state') ?? 'a redo',
    });
  for (const ask of view.asked)
    items.push({
      kind: 'ask',
      attempt: textOf(ask, 'activityRecordId'),
      activityType: textOf(ask, 'activityType'),
      costUsd: null,
      wallMs: null,
      detail: textOf(ask, 'state') ?? 'asked the person',
    });
  const counts: Partial<Record<ReworkKind, number>> = {};
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return { items, counts };
}

export interface RecordParts {
  readonly recordId: string;
  // A `record` citation's `role`, `attempt` and `session` must be one of these.
  readonly roles: readonly string[];
  readonly attempts: readonly string[];
  readonly sessions: readonly string[];
  // A `code` citation's `commit` must be one of these.
  readonly commits: readonly string[];
}

/** What a citation of this record may name. */
export function recordParts(view: RecordView, commits: ReadonlySet<string>): RecordParts {
  return {
    recordId: view.recordId,
    roles: [...view.partRoles],
    attempts: view.attempts.map((attempt) => attempt.key),
    sessions: view.attempts.flatMap((attempt) =>
      attempt.sessions.flatMap((row) => (typeof row['id'] === 'string' ? [row['id']] : [])),
    ),
    commits: [...commits],
  };
}
