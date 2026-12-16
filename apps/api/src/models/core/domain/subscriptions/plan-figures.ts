// What admins can act on (tokens-and-cost-everywhere 6.3–6.4): a month of plan rows turned into
// each plan's value against its price and each model's $ per 1M tokens, cache-hit rate and cache
// savings. Pure: the rows are the published view's (`IPlanMonths`), the rates the current
// effective ones (`IModelRates.ratesFor`) — no SQL holds a rate (`dm-19-cr19-savings-current-rates`).
//
// - Plan value = what is known of the month's API-equivalent $ ÷ the plan's current price; no
//   price (null or 0) is "no price set" (null). Unpriced or running sessions make it a lower bound.
// - $ per 1M tokens = the priced sessions' $ ÷ their input (cache included) + output tokens.
// - Cache-hit rate = known cached ÷ the input of the sessions whose cache is known.
// - Cache savings = known cached × (prompt − cache-read rate), at current rates: no rate, no
//   cache-read rate or no cache reported is "not known"; a failed rates read "rates unavailable";
//   a measured zero is 0.

import type {
  PlanFigure,
  PlanFigures,
  PlanModelFigure,
  PlanSavings,
  UsageSummary,
} from '@rogo/api-schemas';

import type { ModelRatesAnswer } from '../../ports/ModelRates.port.js';
import type { PlanMonthRow } from '../../ports/PlanMonths.port.js';
import { roundUsd } from '../request-cost.js';

// A plan the page lists, with or without usage this month.
export interface PlanOfMonth {
  readonly subscription: PlanFigure['subscription'];
  readonly planPriceUsdMonthly: number | null;
}

// Rows added up: the same fields, summed.
type Sums = Omit<PlanMonthRow, 'month' | 'subscriptionId' | 'model' | 'planPriceUsdMonthly'>;

const NONE: Sums = {
  sessions: 0,
  runningSessions: 0,
  unpricedSessions: 0,
  estimatedUsd: 0,
  unpricedKnownUsd: 0,
  tokensIn: 0,
  tokensOut: 0,
  tokensCached: 0,
  cacheKnownTokensIn: 0,
  cacheUnknownSessions: 0,
  pricedTokensIn: 0,
  pricedTokensOut: 0,
};

function sumOf(rows: readonly PlanMonthRow[]): Sums {
  let out = NONE;
  for (const r of rows) {
    out = {
      sessions: out.sessions + r.sessions,
      runningSessions: out.runningSessions + r.runningSessions,
      unpricedSessions: out.unpricedSessions + r.unpricedSessions,
      estimatedUsd: out.estimatedUsd + r.estimatedUsd,
      unpricedKnownUsd: out.unpricedKnownUsd + r.unpricedKnownUsd,
      tokensIn: out.tokensIn + r.tokensIn,
      tokensOut: out.tokensOut + r.tokensOut,
      tokensCached: out.tokensCached + r.tokensCached,
      cacheKnownTokensIn: out.cacheKnownTokensIn + r.cacheKnownTokensIn,
      cacheUnknownSessions: out.cacheUnknownSessions + r.cacheUnknownSessions,
      pricedTokensIn: out.pricedTokensIn + r.pricedTokensIn,
      pricedTokensOut: out.pricedTokensOut + r.pricedTokensOut,
    };
  }
  return out;
}

// The spend both tables carry, in the one usage shape: every $ is an estimate (a stamped session
// ran on its plan); an unpriced session's known part is the lower bound.
function spendOf(s: Sums): { sessions: number; runningSessions: number; usage: UsageSummary } {
  return {
    sessions: s.sessions,
    runningSessions: s.runningSessions,
    usage: {
      chargedUsd: 0,
      estimatedUsd: roundUsd(s.estimatedUsd),
      records: s.sessions,
      unpricedRecords: s.unpricedSessions,
      lowerBound:
        s.unpricedSessions === 0
          ? null
          : { usd: roundUsd(s.unpricedKnownUsd), estimatedUsd: roundUsd(s.unpricedKnownUsd) },
      running: s.runningSessions > 0,
      tokens:
        s.sessions === 0
          ? null
          : {
              in: s.tokensIn,
              // Unknown when every session's cache is.
              cached: s.cacheUnknownSessions === s.sessions ? null : s.tokensCached,
              out: s.tokensOut,
            },
      unknownCachedSessions: s.cacheUnknownSessions,
    },
  };
}

/** Cached tokens × (prompt − cache-read rate) at the model's current rates, or why not. */
export function savingsOf(
  model: string | null,
  s: Pick<Sums, 'tokensCached' | 'cacheKnownTokensIn'>,
  rates: ModelRatesAnswer,
): PlanSavings {
  if (!rates.ok) return { status: 'rates_unavailable', usd: null };
  const rate = model === null ? undefined : rates.byModel.get(model);
  if (typeof rate?.cacheRead !== 'number' || s.cacheKnownTokensIn === 0) {
    return { status: 'not_known', usd: null };
  }
  return {
    status: 'known',
    usd: roundUsd(Math.max(0, s.tokensCached * (rate.prompt - rate.cacheRead))),
  };
}

function modelFigureOf(
  model: string | null,
  rows: readonly PlanMonthRow[],
  rates: ModelRatesAnswer,
): PlanModelFigure {
  const s = sumOf(rows);
  const pricedTokens = s.pricedTokensIn + s.pricedTokensOut;
  // The priced sessions' $ alone: an unpriced session's tokens are in no denominator.
  const pricedUsd = s.estimatedUsd;
  return {
    model,
    ...spendOf(s),
    usdPerMillionTokens: pricedTokens === 0 ? null : (pricedUsd * 1_000_000) / pricedTokens,
    cacheHitRate: s.cacheKnownTokensIn === 0 ? null : s.tokensCached / s.cacheKnownTokensIn,
    savings: savingsOf(model, s, rates),
  };
}

// Rows grouped by model, most API-equivalent $ first; an unknown model last.
function byModel(rows: readonly PlanMonthRow[], rates: ModelRatesAnswer): PlanModelFigure[] {
  const groups = new Map<string | null, PlanMonthRow[]>();
  for (const row of rows) groups.set(row.model, [...(groups.get(row.model) ?? []), row]);
  return [...groups]
    .map(([model, group]) => modelFigureOf(model, group, rates))
    .toSorted(
      (a, b) =>
        Number(a.model === null) - Number(b.model === null) ||
        b.usage.estimatedUsd - a.usage.estimatedUsd ||
        (a.model ?? '').localeCompare(b.model ?? ''),
    );
}

/** The month's figures: every plan listed (a plan with no sessions reads 0), and every model. */
export function planFiguresOf(
  month: string,
  plans: readonly PlanOfMonth[],
  rows: readonly PlanMonthRow[],
  rates: ModelRatesAnswer,
): PlanFigures {
  const listed = new Set(plans.map((p) => p.subscription));
  // A subscription whose row is gone still has usage: it is listed with no price.
  const orphans = [...new Set(rows.map((r) => r.subscriptionId))]
    .filter((id) => !listed.has(id as PlanFigure['subscription']))
    .map((id) => ({ subscription: id as PlanFigure['subscription'], planPriceUsdMonthly: null }));
  return {
    month,
    plans: [...plans, ...orphans].map((plan) => {
      const own = rows.filter((r) => r.subscriptionId === plan.subscription);
      const s = sumOf(own);
      const price = plan.planPriceUsdMonthly;
      const knownUsd = s.estimatedUsd + s.unpricedKnownUsd;
      return {
        subscription: plan.subscription,
        planPriceUsdMonthly: price,
        ...spendOf(s),
        planValue: price === null || price <= 0 ? null : knownUsd / price,
        planValueLowerBound: s.unpricedSessions > 0 || s.runningSessions > 0,
        models: byModel(own, rates),
      };
    }),
    models: byModel(rows, rates),
  };
}

/** The current UTC month as `YYYY-MM`. */
export function monthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}
