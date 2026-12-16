// The tokens and split behind a dollar amount, over exactly the sessions that amount sums
// (tokens-and-cost-everywhere 5.0, `dm-18-cr18-usage-summary-one-shape`): `sessionCostOf`'s
// answers reduced to the wire's `UsageSummary`, which is `formatUsage`'s own input. A surface
// hands in the sessions it already counts — the footer's one session, a record's sessions, a redo
// preview's finished records — and never picks a different set for the tokens than for the
// dollars. Combining summaries (`combineUsage`) and folding a record's sessions into one record
// (`asOneRecord`) live with the shape in `@rogo/api-schemas`, so the web adds them the same way.
//
// Pure: no clock, no I/O, no environment, and no branch on a harness id.

import { NO_USAGE, type UsageSummary } from '@rogo/api-schemas';

import { roundUsd } from './request-cost.js';
import { type SessionCost, sessionCostOf } from './session-cost.js';

/**
 * The usage of these sessions, each a record: priced ones split charged / estimated, unpriced ones
 * counted with what is known of them as a lower bound, tokens summed with an unknown cache kept
 * unknown. `running` says a counted session has not ended, so the amount is so far.
 */
export function usageSummaryOf(costs: readonly SessionCost[], running: boolean): UsageSummary {
  if (costs.length === 0) return { ...NO_USAGE, running };
  let chargedUsd = 0;
  let estimatedUsd = 0;
  let unpricedRecords = 0;
  let boundUsd = 0;
  let boundEstimatedUsd = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let cached = 0;
  let unknownCachedSessions = 0;
  for (const cost of costs) {
    if (cost.usd === null) {
      unpricedRecords += 1;
      boundUsd += cost.knownUsd;
      boundEstimatedUsd += cost.knownEstimatedUsd;
    } else {
      chargedUsd += cost.chargedUsd;
      estimatedUsd += cost.estimatedUsd;
    }
    tokensIn += cost.tokens.in;
    tokensOut += cost.tokens.out;
    if (cost.tokens.cached === null) unknownCachedSessions += 1;
    else cached += cost.tokens.cached;
  }
  return {
    chargedUsd: roundUsd(chargedUsd),
    estimatedUsd: roundUsd(estimatedUsd),
    records: costs.length,
    unpricedRecords,
    lowerBound:
      unpricedRecords === 0
        ? null
        : { usd: roundUsd(boundUsd), estimatedUsd: roundUsd(boundEstimatedUsd) },
    running,
    tokens: {
      in: tokensIn,
      // Unknown only when no session reported its cache; the known share otherwise, with the
      // sessions that did not report counted apart.
      cached: unknownCachedSessions === costs.length ? null : cached,
      out: tokensOut,
    },
    unknownCachedSessions,
  };
}

/**
 * The estimated share of a live session amount (tokens-and-cost-everywhere 5.2,
 * `dm-18-cr18-usage-tick-estimated-part`): `sessionCostOf`'s split of `costUsd` by the route the
 * session was opened on — the whole amount on a plan, none on a key route (a live tick sees no
 * request rows), never decided from a harness id. What a `usage.tick` carries as
 * `costEstimatedUsd`, so a live amount on a plan reads `~`.
 */
export function liveEstimatedUsdOf(
  authMode: 'subscription' | 'api_key' | 'none',
  costUsd: number,
): number {
  return sessionCostOf(
    {
      authMode,
      hasSubscriptionLink: false,
      provider: null,
      model: null,
      apiCostUsd: costUsd,
      tokensInput: 0,
      tokensOutput: 0,
      tokensCachedInput: null,
    },
    [],
  ).estimatedUsd;
}
