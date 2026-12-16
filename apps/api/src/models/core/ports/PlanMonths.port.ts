// A plan's month (tokens-and-cost-everywhere 6.3): the published `run_insights.v_plan_month` rows
// of one calendar month (UTC) — one per subscription and model, over the sessions stamped with a
// subscription, each once, in the month its own start falls in. The subscriptions page reads it
// through here; Grafana reads the same view. One read, no writes: the view's SQL is the one place
// a month's sessions are added up, and the port's shared contract
// (`test/port-contracts/PlanMonths.contract.ts`) holds the fake to the same answers.

// One view row. Every $ is API-equivalent (a stamped session ran on its plan).
export interface PlanMonthRow {
  // `YYYY-MM`.
  readonly month: string;
  readonly subscriptionId: string;
  // The model that answered; null when the sessions named none.
  readonly model: string | null;
  // The plan's current price; null: none set.
  readonly planPriceUsdMonthly: number | null;
  readonly sessions: number;
  readonly runningSessions: number;
  readonly unpricedSessions: number;
  // The priced sessions' totals, and the priced requests of the unpriced ones.
  readonly estimatedUsd: number;
  readonly unpricedKnownUsd: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  // The known cached share, over the sessions whose cache is known (`cacheKnownTokensIn`).
  readonly tokensCached: number;
  readonly cacheKnownTokensIn: number;
  readonly cacheUnknownSessions: number;
  // The priced sessions' tokens: the $-per-1M denominator.
  readonly pricedTokensIn: number;
  readonly pricedTokensOut: number;
}

export interface IPlanMonths {
  // Every row of the month (`YYYY-MM`), by subscription then model. A failed read throws; it is
  // never an empty month.
  readMonth(month: string): Promise<PlanMonthRow[]>;
}

let _impl: IPlanMonths | undefined;

export function registerPlanMonths(impl: IPlanMonths): void {
  _impl = impl;
}

export function getPlanMonths(): IPlanMonths {
  if (!_impl) {
    throw new Error('IPlanMonths not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPlanMonths(): void {
  _impl = undefined;
}
