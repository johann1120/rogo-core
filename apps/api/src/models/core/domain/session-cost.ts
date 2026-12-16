// What one agent session cost, split by how its model was reached (CR-17, D1): charged where a
// key route billed per call, estimated (API-equivalent, list price) where the work ran on a plan,
// free, or unpriced. The ONE rule every reader of a session's split calls — the snapshot's record
// costs, the run baselines and run.numbers@2 — so the same session reads the same everywhere.
//
// Pure: no clock, no I/O, no environment, and no branch on a harness id. The route is the
// session's recorded `auth_mode`; a row from before that column falls back to the inference the
// run audit's reads have always made (`run-insights/core/run-audit/checks/reads.ts`
// `sessionFacts`), so an old record's route here equals the one run.numbers@1 reports for it.

import { roundUsd } from './request-cost.js';

// How a session's model was reached: a provider route billed per call (`api_key`), a harness's
// own login on a plan (`subscription`), or no model at all (`none`).
export type SessionRouteKind = 'api_key' | 'subscription' | 'none';

// What a session's route is decided from.
export interface SessionRouteEvidence {
  // `agent_sessions.auth_mode` — recorded when the link was chosen; null on a row from before.
  readonly authMode: string | null;
  // The legacy hints, read only when `authMode` is null: a subscription link in the session's
  // metadata, the provider it ran through, the model that ran.
  readonly hasSubscriptionLink: boolean;
  readonly provider: string | null;
  readonly model: string | null;
}

export interface CostedSession extends SessionRouteEvidence {
  // `agent_sessions.api_cost_usd`: a number is the cost, 0 is free, null is unpriced.
  readonly apiCostUsd: number | null;
  // Cache included in input, as the column holds it.
  readonly tokensInput: number;
  readonly tokensOutput: number;
  // `agent_sessions.tokens_cached_input`: null when the harness never reported it, or the row
  // is from before the column. An explicit 0 is a measured 0.
  readonly tokensCachedInput: number | null;
}

// One of the session's own model requests (joined by its session id, never by its record).
export interface CostedRequest {
  readonly costUsd: number | null;
  // `charged` | `estimated` | null.
  readonly costSource: string | null;
  // Null when the request reports no cached count.
  readonly tokensCachedInput: number | null;
}

export interface SessionTokens {
  readonly in: number;
  // Null when unknown — never a 0 the session did not report.
  readonly cached: number | null;
  readonly out: number;
}

export interface SessionCost {
  readonly route: SessionRouteKind;
  // The session's priced total: null when unpriced, 0 when free.
  readonly usd: number | null;
  // The split of `usd`: charged + estimated = usd for a priced session; both 0 when unpriced.
  readonly chargedUsd: number;
  readonly estimatedUsd: number;
  // What is known of the session's cost: `usd` when priced, else its priced requests (a lower
  // bound), and how much of that is an estimate.
  readonly knownUsd: number;
  readonly knownEstimatedUsd: number;
  readonly tokens: SessionTokens;
  readonly cacheUnknown: boolean;
}

const RECORDED_ROUTES: ReadonlySet<string> = new Set(['api_key', 'subscription', 'none']);

function isRecordedRoute(value: string | null): value is SessionRouteKind {
  return value !== null && RECORDED_ROUTES.has(value);
}

// The recorded auth mode when there is one; else link → subscription, provider → api_key,
// model → subscription, nothing → none. A recorded auth mode wins over conflicting hints.
export function routeOfSession(evidence: SessionRouteEvidence): SessionRouteKind {
  if (isRecordedRoute(evidence.authMode)) return evidence.authMode;
  if (evidence.hasSubscriptionLink) return 'subscription';
  if (evidence.provider !== null) return 'api_key';
  if (evidence.model !== null) return 'subscription';
  return 'none';
}

function priced(requests: readonly CostedRequest[]): { all: number; estimated: number } {
  let all = 0;
  let estimated = 0;
  for (const request of requests) {
    if (request.costUsd === null) continue;
    all += request.costUsd;
    if (request.costSource === 'estimated') estimated += request.costUsd;
  }
  return { all, estimated };
}

function isCachedCount(value: number, tokensInput: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= tokensInput;
}

// The session's cached input: its own count when it reported one, else the sum of its requests'
// counts when any reports one, else unknown. Never both added together; a count outside
// 0..tokensInput is unknown, not clamped (a session's own impossible count is not replaced by
// its requests' — it is the session's report that is broken).
function cachedOf(session: CostedSession, requests: readonly CostedRequest[]): number | null {
  if (session.tokensCachedInput !== null) {
    return isCachedCount(session.tokensCachedInput, session.tokensInput)
      ? session.tokensCachedInput
      : null;
  }
  const reported = requests.flatMap((r) =>
    r.tokensCachedInput === null ? [] : [r.tokensCachedInput],
  );
  if (reported.length === 0) return null;
  const total = reported.reduce((a, b) => a + b, 0);
  return isCachedCount(total, session.tokensInput) ? total : null;
}

function splitOf(
  route: SessionRouteKind,
  usd: number,
  requests: readonly CostedRequest[],
): { chargedUsd: number; estimatedUsd: number } {
  // A plan bills nothing per call: its whole total is the estimate, whatever its requests say.
  if (route === 'subscription') return { chargedUsd: 0, estimatedUsd: roundUsd(usd) };
  // No route: 0 is free; a positive total is conflicting evidence, never claimed as charged.
  if (route === 'none') return { chargedUsd: 0, estimatedUsd: roundUsd(usd) };
  // A key route: what its requests mark estimated, capped at the session total (the total wins
  // over a disagreeing request sum, and requests never add on top); the rest was billed.
  const estimated = Math.min(Math.max(0, priced(requests).estimated), Math.max(0, usd));
  return { chargedUsd: roundUsd(usd - estimated), estimatedUsd: roundUsd(estimated) };
}

// One session's split, from the session row and its own requests.
export function sessionCostOf(
  session: CostedSession,
  requests: readonly CostedRequest[],
): SessionCost {
  const route = routeOfSession(session);
  const cached = cachedOf(session, requests);
  const tokens: SessionTokens = { in: session.tokensInput, cached, out: session.tokensOutput };
  if (session.apiCostUsd === null) {
    const known = priced(requests);
    return {
      route,
      usd: null,
      chargedUsd: 0,
      estimatedUsd: 0,
      knownUsd: roundUsd(known.all),
      knownEstimatedUsd: roundUsd(route === 'subscription' ? known.all : known.estimated),
      tokens,
      cacheUnknown: cached === null,
    };
  }
  const split = splitOf(route, session.apiCostUsd, requests);
  return {
    route,
    usd: roundUsd(session.apiCostUsd),
    ...split,
    knownUsd: roundUsd(session.apiCostUsd),
    knownEstimatedUsd: split.estimatedUsd,
    tokens,
    cacheUnknown: cached === null,
  };
}
