// What a run's model requests cost, and what a run spent against its budget
// (pipeline-efficiency #15). Pure: the lookups live behind
// `IModelRequestPricer`; the rules they feed live here.
//
// A cost is one of THREE facts, the same everywhere a cost is stored
// (`agent_sessions.api_cost_usd`, `model_requests.cost_usd`):
//   a number — what the request cost;
//   0        — genuinely free (an unauthenticated route: nobody to bill);
//   null     — NOT PRICED: billed, and the amount is not known.
// A sum over costs that holds a null is a null — never a partial sum, which
// would read as the whole bill.

import type { ModelRequest, TokenUsage } from '../../../agent-execution/core/domain/agent.js';

// USD per token, as a route publishes them. `cacheRead` is null when the
// route names no cached rate; a request that read from the cache cannot then
// be priced by rates at all — the full input rate would overstate the bill by
// the very factor caching exists to save.
export interface TokenRates {
  readonly prompt: number;
  readonly completion: number;
  readonly cacheRead: number | null;
  // A flat charge per request, when the route has one.
  readonly request: number;
}

// Ten decimals: the scale of the columns (Decimal(14,10)), and far below a
// single cheap token, so float noise in a sum never reaches the record.
export function roundUsd(value: number): number {
  return Math.round(value * 1e10) / 1e10;
}

// A request priced from its tokens at the route's rates — the fallback when
// the provider has no record of the charge itself, and an ESTIMATE
// (`costSource: 'estimated'`). A request that never got its response has no
// token counts (they arrive with the response), so it is not priced: its
// zeros mean "not reported", not "none used".
export function priceAtRates(
  request: Pick<
    ModelRequest,
    'uncachedInputTokens' | 'cachedInputTokens' | 'outputTokens' | 'error'
  >,
  rates: TokenRates,
): number | null {
  if (request.error !== null) return null;
  if (request.cachedInputTokens > 0 && rates.cacheRead === null) return null;
  return roundUsd(
    request.uncachedInputTokens * rates.prompt +
      request.cachedInputTokens * (rates.cacheRead ?? 0) +
      request.outputTokens * rates.completion +
      rates.request,
  );
}

// The sum of the requests' costs when every one is priced, else null.
// Empty is null too: no request says nothing about what a run cost.
export function sumOfRequestCosts(
  requests: readonly Pick<ModelRequest, 'costUsd'>[],
): number | null {
  if (requests.length === 0) return null;
  let total = 0;
  for (const { costUsd } of requests) {
    if (costUsd === undefined || costUsd === null) return null;
    total += costUsd;
  }
  return roundUsd(total);
}

// What the session row says the run cost, once its requests are priced: the
// sum of its requests when every one is priced. When one is not, the figure
// the harness reported for the whole run, if it reported one — a whole-run
// number is not a partial sum — and otherwise null. A run with no requests
// keeps the harness's figure untouched (Claude Code prices itself).
export function runCostOf(
  harnessCost: number | null,
  requests: readonly Pick<ModelRequest, 'costUsd'>[],
): number | null {
  return sumOfRequestCosts(requests) ?? harnessCost;
}

// ── Budget (15c) ─────────────────────────────────────────────────────────────
//
// REPORT ONLY. Nothing reads this to stop a run: the budget has not been
// calibrated on real runs yet, and a cap that fires on an uncalibrated number
// fails good work. Today `taskBudgetTokens` reaches only the Claude runner
// (as the SDK's task budget, which counts cache reads), never dsh. This is the
// number a budget SHOULD count — computed for every harness, so a few runs can
// say where the caps belong before anything enforces them.

export interface BudgetSpend {
  // Uncached input + output. A cache read is never counted: it is the
  // cheapest token there is, a long session re-reads its whole prefix on
  // every request, and counting it charges a run for being cache-friendly.
  readonly tokens: number;
  readonly taskBudgetTokens: number | null;
  // tokens / taskBudgetTokens; null when the agent has no token budget.
  readonly tokenShare: number | null;
  readonly costUsd: number | null;
  readonly maxBudgetUsd: number | null;
  // costUsd / maxBudgetUsd; null when either is unknown.
  readonly costShare: number | null;
}

function share(spent: number | null, cap: number | null): number | null {
  if (spent === null || cap === null || cap <= 0) return null;
  return Math.round((spent / cap) * 10_000) / 10_000;
}

// The tokens a budget counts: every token the model READ minus the cache's
// share (`TokenUsage.inputTokens` holds both), plus every token it wrote.
export function budgetTokensOf(usage: TokenUsage | null | undefined): number {
  if (usage === null || usage === undefined) return 0;
  const cached = usage.cachedInputTokens ?? 0;
  return Math.max(0, usage.inputTokens - cached) + usage.outputTokens;
}

export function budgetSpendOf(
  usage: TokenUsage | null | undefined,
  costUsd: number | null,
  caps: { readonly taskBudgetTokens: number | null; readonly maxBudgetUsd: number | null },
): BudgetSpend {
  const tokens = budgetTokensOf(usage);
  return {
    tokens,
    taskBudgetTokens: caps.taskBudgetTokens,
    tokenShare: share(tokens, caps.taskBudgetTokens),
    costUsd,
    maxBudgetUsd: caps.maxBudgetUsd,
    costShare: share(costUsd, caps.maxBudgetUsd),
  };
}
