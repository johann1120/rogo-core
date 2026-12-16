// A run's requests priced after the run, and what the run then cost
// (pipeline-efficiency #15). `BaseAgent` calls this before it files the
// session row, on a finished run and on one that died with a partial result,
// so the session's `api_cost_usd` and each `model_requests.cost_usd` are
// written from the same prices.
//
// Best-effort: no pricer wired, nothing to price, or a pricer that failed all
// leave the run's own figure standing. Never throws.
//
// A request may arrive already priced by the harness itself — Grok's
// `costUsdTicks`, its notional API price (CR-16). On subscription auth such a
// REPORTED price (finite, positive, `estimated`) is kept: the pricer is asked
// only for the rest, and its answers go back to each one's original position.
// On every other auth mode a reported price is cleared first, on every path,
// so a charged or free route prices exactly as it did. Eligibility reads the
// auth mode and the request's own price fields, never a harness.

import type { Logger } from 'pino';
import { runCostOf, sumOfRequestCosts } from '../../../../models/core/domain/request-cost.js';
import { getModelRequestPricer } from '../../../../models/core/ports/ModelRequestPricer.port.js';
import type { ModelRequest } from '../../../core/domain/agent.js';
import type { ProfileAuthMode } from '../../../core/domain/execution-profile.js';

export interface PriceRunInput {
  readonly requests: readonly ModelRequest[] | undefined;
  // What the harness reported for the whole run (`RunResult.totalCostUsd`).
  readonly harnessCost: number | null;
  // The route the run was pointed at (`RunResult.provider`).
  readonly route: string | null;
  readonly authMode: ProfileAuthMode | null;
  readonly signal?: AbortSignal;
  readonly log: Logger;
}

export interface PricedRun {
  readonly requests: ModelRequest[];
  // `runCostOf`: the requests' sum when every one is priced, else the
  // harness's whole-run figure, else null.
  readonly costUsd: number | null;
}

// The cost columns are Decimal(14,10): four integer digits, so a sum at or
// above this cannot be written as a session total.
const COST_COLUMN_BOUND_USD = 10_000;

function isReported(request: ModelRequest): boolean {
  return (
    request.costSource === 'estimated' &&
    typeof request.costUsd === 'number' &&
    Number.isFinite(request.costUsd) &&
    request.costUsd > 0
  );
}

function cleared(request: ModelRequest): ModelRequest {
  return { ...request, costUsd: null, costSource: null };
}

// `runCostOf`, but a sum the column cannot hold is never the total: the
// harness's whole-run figure stands, or null.
function totalOf(input: PriceRunInput, requests: readonly ModelRequest[]): number | null {
  const sum = sumOfRequestCosts(requests);
  if (sum !== null && sum >= COST_COLUMN_BOUND_USD) {
    input.log.warn(
      {
        route: input.route,
        requests: requests.length,
        filed: input.harnessCost === null ? 'null' : 'harness',
      },
      'agent.requests.total_out_of_range',
    );
    return input.harnessCost;
  }
  return runCostOf(input.harnessCost, requests);
}

export async function priceRun(input: PriceRunInput): Promise<PricedRun | null> {
  const incoming = input.requests;
  if (incoming === undefined || incoming.length === 0) return null;
  const keeps = input.authMode === 'subscription';
  const reportedTotal = incoming.filter((r) => isReported(r)).length;
  const reportedCount = keeps ? reportedTotal : 0;
  const clearedCount = keeps ? 0 : reportedTotal;
  // A kept request is never sent to the pricer and never changed.
  const kept = (request: ModelRequest): boolean => keeps && isReported(request);
  const base =
    clearedCount === 0 ? [...incoming] : incoming.map((r) => (isReported(r) ? cleared(r) : r));
  // With nothing reported and nothing cleared, a missing or failed pricer
  // leaves the run as it came — today's null. Otherwise the kept or cleared
  // list is the answer whatever the pricer does.
  const fallback = (): PricedRun | null => {
    if (reportedCount === 0 && clearedCount === 0) return null;
    if (clearedCount > 0) {
      input.log.info(
        { route: input.route, authMode: input.authMode, cleared: clearedCount },
        'agent.requests.reported_cleared',
      );
    }
    return { requests: base, costUsd: totalOf(input, base) };
  };
  const pricer = getModelRequestPricer();
  if (pricer === null) return fallback();
  const started = Date.now();
  try {
    // Every request but a kept one, in their original relative order.
    const subset = base.filter((r) => !kept(r));
    const prices =
      subset.length === 0
        ? []
        : await pricer.price({
            requests: subset,
            route: input.route,
            authMode: input.authMode,
            ...(input.signal !== undefined && { signal: input.signal }),
          });
    if (prices.length !== subset.length) {
      input.log.warn(
        { route: input.route, subset: subset.length, answers: prices.length },
        'agent.requests.pricing_mismatch',
      );
    }
    // Answer j belongs to the subset's j-th request: walk the list in order,
    // taking the next answer at each request that was asked about.
    let answer = 0;
    const requests = base.map((request) => {
      if (kept(request)) return request;
      const price = prices.at(answer);
      answer += 1;
      return { ...request, costUsd: price?.costUsd ?? null, costSource: price?.costSource ?? null };
    });
    const costUsd = totalOf(input, requests);
    input.log.info(
      {
        route: input.route,
        requests: requests.length,
        reported: reportedCount,
        subset: subset.length,
        cleared: clearedCount,
        charged: requests.filter((r) => r.costSource === 'charged').length,
        estimated: requests.filter((r) => r.costSource === 'estimated').length,
        free: requests.filter((r) => r.costUsd === 0 && r.costSource === null).length,
        unpriced: requests.filter((r) => r.costUsd === null).length,
        costUsd,
        durationMs: Date.now() - started,
      },
      'agent.requests.priced',
    );
    return { requests, costUsd };
  } catch (error) {
    input.log.warn({ route: input.route, err: error }, 'agent.requests.pricing_failed');
    return fallback();
  }
}
