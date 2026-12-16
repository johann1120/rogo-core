// Spec fixtures: the `usage` the api serves beside a record cost or a rollup
// (tokens-and-cost-everywhere 5.0), derived from the fixture's own figures the way
// `usageSummaryOf` + `asOneRecord` / `combineUsage` build it there — so a fixture states its amounts
// once and its usage agrees with them. Test-only: no surface derives a usage.

import type { UsageSummary } from '@rogo/api-schemas';

import type { CostRollup, RecordCost } from '../../../change-requests/lib/snapshotTypes';

type RollupFields = Omit<CostRollup, 'usage'>;
type RecordFields = Omit<RecordCost, 'usage'>;

// A cache is unknown in the usage when every counted session's is.
function tokensOf(
  tokens: { in: number; cached: number; out: number } | undefined,
  unknownSessions: number,
  sessions: number,
): UsageSummary['tokens'] {
  if (tokens === undefined) return null;
  const cached = unknownSessions > 0 && unknownSessions >= sessions ? null : tokens.cached;
  return { in: tokens.in, cached, out: tokens.out };
}

/** A rollup's usage over its records, from its fields. */
export function usageOfRollupFields(r: RollupFields): UsageSummary {
  const unknown = r.unknownCachedSessions ?? 0;
  return {
    chargedUsd: r.usd - r.estimatedUsd,
    estimatedUsd: r.estimatedUsd,
    records: r.records,
    unpricedRecords: r.unpricedRecords,
    lowerBound:
      r.unpricedRecords === 0
        ? null
        : { usd: r.unpricedKnownUsd, estimatedUsd: r.unpricedKnownEstimatedUsd ?? 0 },
    running: r.partialRecords > 0,
    tokens: r.records === 0 ? null : tokensOf(r.tokens, unknown, r.records),
    unknownCachedSessions: unknown,
  };
}

/** A rollup with its usage. */
export function rollupWithUsage(r: RollupFields): CostRollup {
  return { ...r, usage: usageOfRollupFields(r) };
}

/** A record cost's usage as one record, from its fields. */
export function usageOfRecordFields(c: RecordFields): UsageSummary {
  const unknown = c.unknownCachedSessions ?? 0;
  return {
    chargedUsd: c.unpriced ? 0 : c.chargedUsd,
    estimatedUsd: c.unpriced ? 0 : c.estimatedUsd,
    records: 1,
    unpricedRecords: c.unpriced ? 1 : 0,
    lowerBound: c.unpriced ? { usd: c.knownUsd, estimatedUsd: c.estimatedUsd } : null,
    running: c.partial,
    tokens: tokensOf(c.tokens, unknown, c.sessions),
    unknownCachedSessions: unknown,
  };
}

/** A record cost with its usage. */
export function recordWithUsage(c: RecordFields): RecordCost {
  return { ...c, usage: usageOfRecordFields(c) };
}
