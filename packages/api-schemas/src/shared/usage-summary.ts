import { z } from 'zod';

// The tokens and the split behind a dollar amount: the one wire shape every surface that shows $
// carries beside it (tokens-and-cost-everywhere 5.0, decision `dm-18-cr18-usage-summary-one-shape`).
// It is `formatUsage`'s input field for field (apps/web/src/shared/lib/formatUsage.ts), built on
// the api only from `sessionCostOf`'s answers (`models/core/domain/usage-summary.ts`) over exactly
// the sessions the amount sums — no surface computes its own split. Carried as `usage` beside the
// amount it explains; a payload recorded before it has none and reads "tokens not recorded", never
// 0 tokens or a charge (`dm-18-cr18-legacy-usage-not-recorded`).

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();

export const usageSummaryTokensSchema = z.object({
  // Input tokens, cache included.
  in: count,
  // The known cached share of `in`; null when no session reported it — never a 0 nobody measured.
  cached: count.nullable(),
  out: count,
});
export type UsageSummaryTokens = z.infer<typeof usageSummaryTokensSchema>;

export const usageSummarySchema = z.object({
  // The priced records' amount, split: charged where a key route billed, estimated
  // (API-equivalent, list price) where the work ran on a plan.
  chargedUsd: usd,
  estimatedUsd: usd,
  // Records counted, and how many of them are not priced.
  records: count,
  unpricedRecords: count,
  // What is known of the unpriced records (their priced parts), and how much of that is an
  // estimate; null when every record is priced.
  lowerBound: z.object({ usd, estimatedUsd: usd }).nullable(),
  // A counted record is still running: the amount is so far.
  running: z.boolean(),
  // Null when nothing was counted.
  tokens: usageSummaryTokensSchema.nullable(),
  // Sessions whose cached count is unknown.
  unknownCachedSessions: count,
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;

// Nothing counted: no records, no tokens, nothing priced.
export const NO_USAGE: UsageSummary = {
  chargedUsd: 0,
  estimatedUsd: 0,
  records: 0,
  unpricedRecords: 0,
  lowerBound: null,
  running: false,
  tokens: null,
  unknownCachedSessions: 0,
};

// To 1e-10 USD, as the api's `roundUsd` keeps an amount, so sums of many small amounts do not drift.
const round = (value: number): number => Math.round(value * 1e10) / 1e10;

function tokensPlus(
  a: UsageSummaryTokens | null,
  b: UsageSummaryTokens | null,
): UsageSummaryTokens | null {
  if (a === null) return b;
  if (b === null) return a;
  return {
    in: a.in + b.in,
    cached: a.cached === null && b.cached === null ? null : (a.cached ?? 0) + (b.cached ?? 0),
    out: a.out + b.out,
  };
}

function plus(a: UsageSummary, b: UsageSummary): UsageSummary {
  return {
    chargedUsd: round(a.chargedUsd + b.chargedUsd),
    estimatedUsd: round(a.estimatedUsd + b.estimatedUsd),
    records: a.records + b.records,
    unpricedRecords: a.unpricedRecords + b.unpricedRecords,
    lowerBound:
      a.lowerBound === null && b.lowerBound === null
        ? null
        : {
            usd: round((a.lowerBound?.usd ?? 0) + (b.lowerBound?.usd ?? 0)),
            estimatedUsd: round(
              (a.lowerBound?.estimatedUsd ?? 0) + (b.lowerBound?.estimatedUsd ?? 0),
            ),
          },
    running: a.running || b.running,
    tokens: tokensPlus(a.tokens, b.tokens),
    unknownCachedSessions: a.unknownCachedSessions + b.unknownCachedSessions,
  };
}

/**
 * Summaries of disjoint record sets, as one: counts, amounts and tokens add; a cache unknown on
 * every part stays unknown. The one way two usages become one — on the api (a rollup of records)
 * and on the web (a step's rounds, a step across runs) alike.
 */
export function combineUsage(parts: readonly UsageSummary[]): UsageSummary {
  let out: UsageSummary = NO_USAGE;
  for (const part of parts) out = plus(out, part);
  return out;
}

/**
 * Several sessions' usage as ONE record's: a record is unpriced when any of its sessions is, and
 * then everything known of it — its priced sessions and its unpriced sessions' priced requests —
 * is its lower bound, so a rollup counts records, not sessions.
 */
export function asOneRecord(usage: UsageSummary): UsageSummary {
  if (usage.records === 0) return usage;
  if (usage.unpricedRecords === 0) return { ...usage, records: 1 };
  const bound = usage.lowerBound ?? { usd: 0, estimatedUsd: 0 };
  return {
    ...usage,
    chargedUsd: 0,
    estimatedUsd: 0,
    records: 1,
    unpricedRecords: 1,
    lowerBound: {
      usd: round(usage.chargedUsd + usage.estimatedUsd + bound.usd),
      estimatedUsd: round(usage.estimatedUsd + bound.estimatedUsd),
    },
  };
}

// What a live `usage.tick` says of a session so far (`agent-execution/session-event.ts`).
export interface UsageTickFigures {
  readonly inputTokens: number;
  readonly outputTokens: number;
  // Absent: not reported (unknown); 0: measured none.
  readonly cachedInputTokens?: number;
  // Absent: the harness said nothing of cost; null: billed, not reported; 0: free.
  readonly costUsd?: number | null;
  // The estimated share of costUsd, by the session's route; absent on a tick from before it.
  readonly costEstimatedUsd?: number;
}

/**
 * A live tick as one session's usage (tokens-and-cost-everywhere 5.2): the split is the one the
 * emitter computed by the session's route (`costEstimatedUsd`), never decided here. Undefined when
 * the tick says nothing of cost, or is a priced tick from before the estimate travelled with it —
 * not recorded, read by the legacy rule (never `~`, never "charged").
 */
export function usageOfTick(tick: UsageTickFigures, running: boolean): UsageSummary | undefined {
  if (tick.costUsd === undefined) return undefined;
  if (tick.costUsd !== null && tick.costEstimatedUsd === undefined) return undefined;
  const tokens: UsageSummaryTokens = {
    in: tick.inputTokens,
    cached: tick.cachedInputTokens ?? null,
    out: tick.outputTokens,
  };
  const base = {
    records: 1,
    running,
    tokens,
    unknownCachedSessions: tick.cachedInputTokens === undefined ? 1 : 0,
  };
  if (tick.costUsd === null) {
    return {
      ...base,
      chargedUsd: 0,
      estimatedUsd: 0,
      unpricedRecords: 1,
      lowerBound: { usd: 0, estimatedUsd: 0 },
    };
  }
  const estimatedUsd = Math.min(tick.costEstimatedUsd ?? 0, tick.costUsd);
  return {
    ...base,
    chargedUsd: round(tick.costUsd - estimatedUsd),
    estimatedUsd: round(estimatedUsd),
    unpricedRecords: 0,
    lowerBound: null,
  };
}
