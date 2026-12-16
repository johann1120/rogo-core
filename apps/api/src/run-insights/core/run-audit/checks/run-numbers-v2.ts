// `run.numbers@2` (CR-17): `run.numbers@1`'s rows — the run's time, tokens and cost for the run,
// each step (activity type), model, harness and subscription — with every session split by its
// route through the one rule every reader calls (`sessionCostOf`): `cost_usd_charged` where a key
// route billed, `cost_usd_estimated` (API-equivalent, list price) where the work ran on a plan.
// Both split only priced sessions, so `cost_usd` (priced sessions' totals, as in `@1`) is
// `cost_usd_charged + cost_usd_estimated` in every group. `tokens_cached` takes a session's own
// cached count, else its requests' reported sum, never both; a session with neither counts in
// `tokens_cached_unknown_sessions`, never as a cached 0. The three are 0 in every group it emits.
// Never fails, raises no finding and files no work.
//
// What a rebuild can recover: only what the sealed record holds. A record sealed before the
// session columns carries no auth mode and no cached count, and a session sealed unpriced carries
// no price — a rebuild under this check infers the route as `@1` does, counts the cache unknown
// and the price unpriced; it never looks up a current rate, provider or session. A change to this
// check's behaviour is `run.numbers@3` in a new set, never an edit here.

import { roundUsd } from '../../../../models/core/domain/request-cost.js';
import {
  routeOfSession,
  type SessionCost,
  type SessionRouteKind,
  sessionCostOf,
} from '../../../../models/core/domain/session-cost.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import {
  attemptTicketWaitMs,
  attemptWallMs,
  numberOf,
  spanMs,
  textOf,
  triggerOf,
} from './reads.js';
import { attemptSessionsOf, type SessionEvidence } from './reads-v2.js';

const SCOPES = ['run', 'step', 'model', 'harness', 'subscription'] as const;
type Scope = (typeof SCOPES)[number];

const RUN = 'run';

// The split and the unknown cache, in every group the check emits.
const SPLIT_METRICS = ['cost_usd_charged', 'cost_usd_estimated', 'tokens_cached_unknown_sessions'];
const USD_METRICS: ReadonlySet<string> = new Set([
  'cost_usd',
  'cost_usd_charged',
  'cost_usd_estimated',
]);

// Counted on the run even when nothing adds to them, so a chart never has a hole.
const RUN_COUNTERS = [
  'attempts',
  'retries',
  'redos',
  'tokens_in',
  'tokens_cached',
  'tokens_out',
  'cost_usd',
  'ticket_wait_ms',
  'unpriced_sessions',
  'unpriced_subscription_sessions',
  'expected_gaps',
  'unexpected_gaps',
  ...SPLIT_METRICS,
];

class Numbers {
  private readonly values = new Map<
    string,
    { scope: Scope; key: string; metric: string; value: number }
  >();

  add(scope: Scope, key: string, metric: string, value: number | null): void {
    if (value === null) return;
    const id = `${scope}\n${key}\n${metric}`;
    const existing = this.values.get(id);
    if (existing === undefined) this.values.set(id, { scope, key, metric, value });
    else existing.value += value;
  }

  // Every group emitted holds the split's rows, a pair of zeros included.
  withSplit(): void {
    const groups = new Map<string, { scope: Scope; key: string }>();
    for (const v of this.values.values()) groups.set(`${v.scope}\n${v.key}`, v);
    for (const { scope, key } of groups.values()) {
      for (const metric of SPLIT_METRICS) this.add(scope, key, metric, 0);
    }
  }

  private all(): { scope: Scope; key: string; metric: string; value: number }[] {
    return [...this.values.values()].map((v) => ({
      ...v,
      value: USD_METRICS.has(v.metric) ? roundUsd(v.value) : v.value,
    }));
  }

  runValues(): Record<string, number> {
    return Object.fromEntries(
      this.all()
        .filter((v) => v.scope === 'run')
        .map((v) => [v.metric, v.value]),
    );
  }

  rows(): CheckRow[] {
    return this.all()
      .toSorted(
        (a, b) =>
          SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope) ||
          a.key.localeCompare(b.key) ||
          a.metric.localeCompare(b.metric),
      )
      .map((v) => ({ scope: v.scope, key: v.key, metric: v.metric, value: v.value }));
  }
}

function addAttempt(numbers: Numbers, attempt: AttemptView, asOf: string): void {
  const step = attempt.activityType;
  const retried = attempt.attemptNumber > 1 || triggerOf(attempt) === 'resume' ? 1 : 0;
  const timing = attempt.timing;
  for (const [scope, key] of [
    ['run', RUN],
    ['step', step],
  ] as const) {
    numbers.add(scope, key, 'attempts', 1);
    numbers.add(scope, key, 'retries', retried);
    numbers.add(scope, key, 'context_ms', numberOf(timing, 'contextMs'));
    numbers.add(scope, key, 'agent_loop_ms', numberOf(timing, 'agentLoopMs'));
    numbers.add(scope, key, 'deliver_ms', numberOf(timing, 'deliverMs'));
    numbers.add(scope, key, 'ticket_wait_ms', attemptTicketWaitMs(attempt, asOf));
  }
  numbers.add('step', step, 'wall_ms', attemptWallMs(attempt));
  numbers.add('run', RUN, 'attempts_wall_ms', attemptWallMs(attempt));
}

function sessionScopes(
  attempt: AttemptView,
  evidence: SessionEvidence,
  route: SessionRouteKind,
): [Scope, string][] {
  const scopes: [Scope, string][] = [
    ['run', RUN],
    ['step', attempt.activityType],
  ];
  if (route === 'none') return scopes;
  scopes.push(['model', evidence.model ?? 'unknown'], ['harness', evidence.harness ?? 'unknown']);
  if (route === 'subscription') {
    const subscription = evidence.linkHarness ?? evidence.harness;
    if (subscription !== null) scopes.push(['subscription', subscription]);
  }
  return scopes;
}

// A session without a price: on a billed route a gap in the bill, on a subscription by design.
function unpricedMetricOf(cost: SessionCost): string | null {
  if (cost.usd !== null) return null;
  if (cost.route === 'api_key') return 'unpriced_sessions';
  if (cost.route === 'subscription') return 'unpriced_subscription_sessions';
  return null;
}

function addSession(numbers: Numbers, attempt: AttemptView, evidence: SessionEvidence): void {
  const cost = sessionCostOf(evidence.session, evidence.requests);
  const unpriced = unpricedMetricOf(cost);
  for (const [scope, key] of sessionScopes(attempt, evidence, routeOfSession(evidence.session))) {
    numbers.add(scope, key, 'tokens_in', cost.tokens.in);
    numbers.add(scope, key, 'tokens_cached', cost.tokens.cached ?? 0);
    numbers.add(scope, key, 'tokens_out', cost.tokens.out);
    if (cost.cacheUnknown) numbers.add(scope, key, 'tokens_cached_unknown_sessions', 1);
    // Priced sessions only: cost_usd = cost_usd_charged + cost_usd_estimated.
    numbers.add(scope, key, 'cost_usd', cost.usd);
    if (cost.usd !== null) {
      numbers.add(scope, key, 'cost_usd_charged', cost.chargedUsd);
      numbers.add(scope, key, 'cost_usd_estimated', cost.estimatedUsd);
    }
    if (unpriced !== null) numbers.add(scope, key, unpriced, 1);
    if (scope === 'run' || scope === 'step') continue;
    numbers.add(scope, key, 'sessions', 1);
    numbers.add(scope, key, 'wall_ms', spanMs(evidence.startedAt, evidence.endedAt));
  }
}

function numbersOf(view: RecordView): Numbers {
  const numbers = new Numbers();
  for (const metric of RUN_COUNTERS) numbers.add('run', RUN, metric, 0);
  numbers.add(
    'run',
    RUN,
    'wall_ms',
    spanMs(textOf(view.cr, 'startedAt'), textOf(view.cr, 'completedAt')),
  );
  numbers.add('run', RUN, 'redos', view.redos.length);
  numbers.add('run', RUN, 'expected_gaps', view.gaps.filter((g) => g.expected).length);
  numbers.add('run', RUN, 'unexpected_gaps', view.gaps.filter((g) => !g.expected).length);
  for (const attempt of view.attempts) {
    addAttempt(numbers, attempt, view.asOf);
    for (const evidence of attemptSessionsOf(attempt)) addSession(numbers, attempt, evidence);
  }
  numbers.withSplit();
  return numbers;
}

export const runNumbersV2: AuditCheck = {
  id: 'run.numbers@2',
  title:
    "The run's time, tokens and cost — charged apart from estimated — by step, model, harness and subscription",
  severity: 'advisory',
  run(view) {
    const numbers = numbersOf(view);
    return { status: 'pass', findings: [], metrics: numbers.runValues(), rows: numbers.rows() };
  },
};
