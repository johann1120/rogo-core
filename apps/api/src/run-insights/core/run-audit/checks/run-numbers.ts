// `run.numbers@1` (rogo-admin's cost panels, `activity_state`, `step_attempts`): never fails. Rows
// `{scope, key, metric, value}` — one tall table, easy to chart — for the run, each step
// (activity type), model, harness and subscription: wall time, agent-loop, context and deliver
// time, tokens in, cached and out, cost, ticket wait, attempts, retries and redos, unpriced
// sessions and expected gaps. Tokens and cost come from the sessions; `tokens_cached` from the
// model requests that report it.

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import {
  attemptTicketWaitMs,
  attemptWallMs,
  cachedTokensBySession,
  numberOf,
  type SessionFacts,
  sessionFacts,
  spanMs,
  textOf,
  triggerOf,
} from './reads.js';

const SCOPES = ['run', 'step', 'model', 'harness', 'subscription'] as const;
type Scope = (typeof SCOPES)[number];

const RUN = 'run';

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

  runValues(): Record<string, number> {
    return Object.fromEntries(
      [...this.values.values()].filter((v) => v.scope === 'run').map((v) => [v.metric, v.value]),
    );
  }

  rows(): CheckRow[] {
    return [...this.values.values()]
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

function sessionScopes(attempt: AttemptView, session: SessionFacts): [Scope, string][] {
  const scopes: [Scope, string][] = [
    ['run', RUN],
    ['step', attempt.activityType],
  ];
  if (session.route === 'none') return scopes;
  scopes.push(['model', session.model ?? 'unknown'], ['harness', session.harness ?? 'unknown']);
  if (session.subscription !== null) scopes.push(['subscription', session.subscription]);
  return scopes;
}

// A session without a price: on a billed route a gap in the bill, on a subscription by design.
function unpricedMetricOf(session: SessionFacts): string | null {
  if (session.costUsd !== null) return null;
  if (session.route === 'api_key') return 'unpriced_sessions';
  if (session.route === 'subscription') return 'unpriced_subscription_sessions';
  return null;
}

function addSession(
  numbers: Numbers,
  attempt: AttemptView,
  session: SessionFacts,
  cachedTokens: number,
): void {
  const unpriced = unpricedMetricOf(session);
  for (const [scope, key] of sessionScopes(attempt, session)) {
    numbers.add(scope, key, 'tokens_in', session.tokensIn);
    numbers.add(scope, key, 'tokens_cached', cachedTokens);
    numbers.add(scope, key, 'tokens_out', session.tokensOut);
    numbers.add(scope, key, 'cost_usd', session.costUsd);
    if (unpriced !== null) numbers.add(scope, key, unpriced, 1);
    if (scope === 'run' || scope === 'step') continue;
    numbers.add(scope, key, 'sessions', 1);
    numbers.add(scope, key, 'wall_ms', spanMs(session.startedAt, session.endedAt));
  }
}

function addSessions(numbers: Numbers, attempt: AttemptView): void {
  const cached = cachedTokensBySession(attempt);
  for (const session of attempt.sessions.map((row) => sessionFacts(row))) {
    addSession(numbers, attempt, session, cached.get(session.id ?? '') ?? 0);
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
    addSessions(numbers, attempt);
  }
  return numbers;
}

export const runNumbers: AuditCheck = {
  id: 'run.numbers@1',
  title: "The run's time, tokens and cost, by step, model, harness and subscription",
  severity: 'advisory',
  run(view) {
    const numbers = numbersOf(view);
    return { status: 'pass', findings: [], metrics: numbers.runValues(), rows: numbers.rows() };
  },
};
