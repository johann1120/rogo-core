// `IPlanMonths` over the published `run_insights.v_plan_month` (tokens-and-cost-everywhere 6.3):
// one bound month, read as the view serves it — the same rows Grafana reads. The view does the
// adding up; this maps its numeric and bigint columns to numbers and nothing else.

import type { PrismaClient } from '@prisma/client';

import type { IPlanMonths, PlanMonthRow } from '../../../core/ports/PlanMonths.port.js';

interface ViewRow {
  month: Date;
  subscription_id: string;
  model: string | null;
  plan_price_usd_monthly: number | null;
  sessions: number;
  running_sessions: number;
  unpriced_sessions: number;
  estimated_usd: number;
  unpriced_known_usd: number;
  tokens_in: bigint;
  tokens_out: bigint;
  tokens_cached: bigint;
  cache_known_tokens_in: bigint;
  cache_unknown_sessions: number;
  priced_tokens_in: bigint;
  priced_tokens_out: bigint;
}

export class PrismaPlanMonths implements IPlanMonths {
  constructor(private readonly prisma: PrismaClient) {}

  async readMonth(month: string): Promise<PlanMonthRow[]> {
    const first = `${month}-01`;
    const rows = await this.prisma.$queryRaw<ViewRow[]>`
      SELECT month, subscription_id, model, plan_price_usd_monthly, sessions, running_sessions,
             unpriced_sessions, estimated_usd, unpriced_known_usd, tokens_in, tokens_out,
             tokens_cached, cache_known_tokens_in, cache_unknown_sessions, priced_tokens_in,
             priced_tokens_out
      FROM run_insights.v_plan_month
      WHERE month = ${first}::date
      ORDER BY subscription_id, model NULLS LAST`;
    return rows.map((r) => ({
      month,
      subscriptionId: r.subscription_id,
      model: r.model,
      planPriceUsdMonthly: r.plan_price_usd_monthly,
      sessions: r.sessions,
      runningSessions: r.running_sessions,
      unpricedSessions: r.unpriced_sessions,
      estimatedUsd: r.estimated_usd,
      unpricedKnownUsd: r.unpriced_known_usd,
      tokensIn: Number(r.tokens_in),
      tokensOut: Number(r.tokens_out),
      tokensCached: Number(r.tokens_cached),
      cacheKnownTokensIn: Number(r.cache_known_tokens_in),
      cacheUnknownSessions: r.cache_unknown_sessions,
      pricedTokensIn: Number(r.priced_tokens_in),
      pricedTokensOut: Number(r.priced_tokens_out),
    }));
  }
}
