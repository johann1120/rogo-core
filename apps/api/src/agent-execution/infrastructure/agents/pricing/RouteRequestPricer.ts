// Prices a run's model requests by asking the ROUTE each one went through
// (pipeline-efficiency #15). The route is the billable fact — the same model
// is free on ml01 and metered through a gateway — so this keys on the route a
// request names and never on which harness sent it. The route's URL is its
// provider row (`IProviderRegistry`); its credential is the box's
// `ROGO_PROVIDER_<ID>_KEY` (`providerKeyEnv`), read when the run is priced.
//
// Per request, in this order:
//   0. `authMode: 'none'` → 0, before anything is read. Nobody is there to bill.
//   S. `authMode: 'subscription'` (CR-14): the tokens at the model's API-equivalent rates —
//      an operator's override for the exact id, else the reviewed snapshot's row
//      (`IModelRates`) — for the model that answered, or the one asked for when none is
//      recorded. → `costSource: 'estimated'`. Read once per call, bounded by
//      `requestTimeoutMs` and what is left of `budgetMs`; a read that fails or answers late
//      is logged and dropped. A request it cannot price this way (no rates for its model, an
//      error, no tokens) takes the route path below, as before. An estimate out of the stored
//      range (Decimal(14,10)) stays unpriced, and so does every estimate of a call whose priced
//      sum would be: the session total is that sum, and it must fit its column.
//   1. A route whose key is unset or empty on this box → 0.
//   2. The provider's own record of the charge: `GET <route>/generation?id=<id>`
//      with the route's key, for a request that kept its response id
//      (OpenRouter's `gen-…`). `data.total_cost` is what the account was
//      charged, cache discount already applied; under bring-your-own-key it is
//      only the gateway's fee, and `upstream_inference_cost` is added on.
//      → `costSource: 'charged'`.
//   3. Where there is no such record: the tokens at the rates the route
//      publishes for the model that answered (`GET <route>/models`,
//      `pricing.prompt` / `completion` / `input_cache_read` / `request`, USD per
//      token), cache reads at the cached rate. → `costSource: 'estimated'`.
//   4. Otherwise null — not priced. That includes a request that never got a
//      response on a billed route: it has no id and no token counts.
//
// The key goes only to the route's own base URL, the host the harness already
// sends it to, and is never logged. Everything here is best-effort and bounded
// in time: a run's pricing never fails its step and never holds it for longer
// than `budgetMs`.

import { setTimeout as delay } from 'node:timers/promises';

import type { Logger } from 'pino';
import { providerKeyEnv } from '../../../../models/core/domain/providers/provider.js';
import {
  priceAtRates,
  roundUsd,
  type TokenRates,
} from '../../../../models/core/domain/request-cost.js';
import type {
  IModelRates,
  ModelRatesAnswer,
} from '../../../../models/core/ports/ModelRates.port.js';
import type {
  IModelRequestPricer,
  PriceRequestsInput,
  RequestPrice,
} from '../../../../models/core/ports/ModelRequestPricer.port.js';
import type { IProviderRegistry } from '../../../../models/core/ports/ProviderRegistry.port.js';
import type { ModelRequest } from '../../../core/domain/agent.js';

export interface PricingLimits {
  // Lookups in flight at once, across the run's requests.
  readonly concurrency: number;
  // One HTTP call.
  readonly requestTimeoutMs: number;
  // The whole run's pricing. Past it, what is left stays unpriced.
  readonly budgetMs: number;
  // Waits before asking again for a charge the provider has not recorded
  // YET (404) or could not answer (429, 5xx, no reply). The last requests of
  // a run are the ones still being written up when the run closes.
  readonly notYetDelaysMs: readonly number[];
  // How long a route's published rates are reused.
  readonly ratesTtlMs: number;
}

const DEFAULT_LIMITS: PricingLimits = {
  concurrency: 4,
  requestTimeoutMs: 5000,
  budgetMs: 20_000,
  notYetDelaysMs: [1000, 2000, 4000],
  ratesTtlMs: 60 * 60 * 1000,
};

export interface RouteRequestPricerOptions {
  // Where a route id becomes a provider row and its URL. Asked per request;
  // the registry keeps its rows briefly, so a run's many requests on one route
  // do not each reach the database.
  readonly registry: Pick<IProviderRegistry, 'provider'>;
  // Where a route's credential is read, by the variable its id derives
  // (`providerKeyEnv`). Read at pricing time, as the harness does.
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
  readonly limits?: Partial<PricingLimits>;
  readonly logger?: Logger;
  // API-equivalent rates for subscription requests (CR-14). Without it, a subscription request
  // takes the route path alone, as it did before.
  readonly modelRates?: Pick<IModelRates, 'ratesFor'>;
}

// The largest cost the record holds: `model_requests.cost_usd` and
// `agent_sessions.api_cost_usd` are Decimal(14,10).
export const MAX_STORED_USD = 9999.999_999_999_9;

type RateTable = ReadonlyMap<string, TokenRates>;

// A provider that has a URL on this box: the only kind a request can have
// gone through, and the only kind asked about its charges.
interface PricedRoute {
  readonly id: string;
  readonly baseURL: string;
}

// One `price` call's state.
interface Call {
  readonly deadline: number;
  readonly signal: AbortSignal | undefined;
  readonly keys: ReadonlyMap<string, string | undefined>;
  // Routes whose charge lookup came back empty after every wait: the rest of
  // this run's requests on them ask once and do not wait again — a route with
  // no such endpoint would otherwise cost the full wait per request.
  readonly stoppedWaiting: Set<string>;
  readonly rateTables: Map<string, Promise<RateTable | null>>;
  // This call's model rates, read once before any request is priced; null when not asked.
  readonly modelRates: ModelRatesAnswer | null;
  // The requests priced at model rates, by index: the ones the aggregate guard may unprice.
  readonly atModelRates: Set<number>;
}

const FREE: RequestPrice = { costUsd: 0, costSource: null };
const UNPRICED: RequestPrice = { costUsd: null, costSource: null };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function usd(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

// A published rate: a decimal string (OpenRouter) or a number. `-1` marks a
// variable price, which prices nothing.
function perToken(value: unknown): number | null {
  if (typeof value === 'string') return value.trim() === '' ? null : usd(Number(value));
  return usd(value);
}

// What the provider's record of one generation says it cost.
export function chargeOf(body: unknown): number | null {
  const data = record(record(body)['data']);
  const total = usd(data['total_cost']);
  if (total === null) return null;
  if (data['is_byok'] !== true) return total;
  const upstream = usd(data['upstream_inference_cost']);
  return upstream === null ? null : roundUsd(total + upstream);
}

function ratesOf(pricing: Record<string, unknown>): TokenRates | null {
  const prompt = perToken(pricing['prompt']);
  const completion = perToken(pricing['completion']);
  if (prompt === null || completion === null) return null;
  return {
    prompt,
    completion,
    cacheRead: perToken(pricing['input_cache_read']),
    request: perToken(pricing['request']) ?? 0,
  };
}

// A route's `/models` listing as model id → rates. Listed under its id and,
// where the id is not already taken, its canonical slug.
export function rateTableOf(body: unknown): RateTable | null {
  const data = record(body)['data'];
  if (!Array.isArray(data)) return null;
  const table = new Map<string, TokenRates>();
  for (const entry of data as unknown[]) {
    const { id, canonical_slug: slug, pricing } = record(entry);
    const rates = ratesOf(record(pricing));
    if (rates === null) continue;
    if (typeof id === 'string' && id !== '') table.set(id, rates);
    if (typeof slug === 'string' && slug !== '' && !table.has(slug)) table.set(slug, rates);
  }
  return table;
}

function endpoint(route: PricedRoute, suffix: string): string {
  let base = route.baseURL;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/${suffix}`;
}

// At most `concurrency` tasks running at once; results keep their order.
function limiter(concurrency: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= Math.max(1, concurrency)) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

export class RouteRequestPricer implements IModelRequestPricer {
  private readonly limits: PricingLimits;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  // Rates that were read, per route, for `ratesTtlMs`. A failed read is kept
  // for the one call only.
  private readonly rateCache = new Map<string, { at: number; table: RateTable }>();

  constructor(private readonly options: RouteRequestPricerOptions) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sleep =
      options.sleep ??
      (async (ms, signal) => {
        try {
          await delay(ms, undefined, signal === undefined ? {} : { signal });
        } catch (error: unknown) {
          // Cancelled: stop waiting; the next lookup sees the abort.
          options.logger?.debug({ err: error }, 'pricing.wait_cancelled');
        }
      });
    this.now = options.now ?? Date.now;
  }

  async price(input: PriceRequestsInput): Promise<RequestPrice[]> {
    const deadline = this.now() + this.limits.budgetMs;
    const call: Call = {
      deadline,
      signal: input.signal,
      keys: new Map(Object.entries(this.options.env)),
      stoppedWaiting: new Set(),
      rateTables: new Map(),
      modelRates: await this.readModelRates(input, deadline),
      atModelRates: new Set(),
    };
    const limit = limiter(this.limits.concurrency);
    const prices = await Promise.all(
      input.requests.map((request, index) =>
        limit(async () => await this.safely(request, index, input, call)),
      ),
    );
    return this.withinStoredRange(prices, call);
  }

  // The model rates of every model the call's requests name, in one read; null when the call is
  // not on a subscription, nothing names a model, or no rates are wired.
  private async readModelRates(
    input: PriceRequestsInput,
    deadline: number,
  ): Promise<ModelRatesAnswer | null> {
    const port = this.options.modelRates;
    if (port === undefined || input.authMode !== 'subscription') return null;
    const models = [
      ...new Set(input.requests.flatMap((request) => request.answeredModel ?? request.model ?? [])),
    ];
    if (models.length === 0) return null;
    const started = this.now();
    const timeoutMs = Math.max(0, Math.min(this.limits.requestTimeoutMs, deadline - started));
    let answer: ModelRatesAnswer;
    try {
      answer = await port.ratesFor(models, {
        ...(input.signal !== undefined && { signal: input.signal }),
        timeoutMs,
      });
    } catch {
      // silent-catch-ok: a read that throws is a failed read, logged below as read_failed (store_failed)
      answer = { ok: false, reason: 'store_failed' };
    }
    const durationMs = this.now() - started;
    // An answer later than its bound is not used, whatever it says.
    if (answer.ok && durationMs > timeoutMs) answer = { ok: false, reason: 'timeout' };
    if (!answer.ok) {
      this.options.logger?.warn(
        { models: models.length, reasonCode: answer.reason, timeoutMs, durationMs },
        'pricing.model_rates.read_failed',
      );
    }
    return answer;
  }

  // A request on a subscription at its model's rates, or null when it cannot be priced that way.
  private atModelRates(request: ModelRequest, index: number, call: Call): RequestPrice | null {
    if (call.modelRates?.ok !== true || request.error !== null) return null;
    const tokens = [request.uncachedInputTokens, request.cachedInputTokens, request.outputTokens];
    if (tokens.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
    if (tokens.every((n) => n === 0)) return null;
    const model = request.answeredModel ?? request.model;
    const rates = model === null ? undefined : call.modelRates.byModel.get(model);
    if (rates === undefined) return null;
    const estimated = priceAtRates(request, rates);
    if (estimated === null) return null;
    if (!Number.isFinite(estimated) || estimated < 0 || estimated > MAX_STORED_USD) {
      this.options.logger?.warn(
        { requestIndex: request.index, reasonCode: 'request_over_range' },
        'pricing.model_rates.out_of_range',
      );
      return UNPRICED;
    }
    call.atModelRates.add(index);
    return { costUsd: estimated, costSource: 'estimated' };
  }

  // The session total is the sum of its requests, and it must fit its column: when the call's
  // priced sum does not, every estimate made at model rates is unpriced, so the session falls back
  // to the harness's own figure or to null. A call priced by its route alone is left as it was.
  private withinStoredRange(prices: RequestPrice[], call: Call): RequestPrice[] {
    if (call.atModelRates.size === 0) return prices;
    const total = prices.reduce((sum, price) => sum + (price.costUsd ?? 0), 0);
    if (Number.isFinite(total) && total <= MAX_STORED_USD) return prices;
    this.options.logger?.warn(
      { reasonCode: 'aggregate_over_range', demoted: call.atModelRates.size },
      'pricing.model_rates.out_of_range',
    );
    return prices.map((price, index) => (call.atModelRates.has(index) ? UNPRICED : price));
  }

  private async safely(
    request: ModelRequest,
    index: number,
    input: PriceRequestsInput,
    call: Call,
  ): Promise<RequestPrice> {
    try {
      return await this.priceOne(request, index, input, call);
    } catch (error) {
      this.options.logger?.warn(
        {
          route: request.provider ?? input.route,
          err: error,
        },
        'pricing.request.failed',
      );
      return UNPRICED;
    }
  }

  private async priceOne(
    request: ModelRequest,
    index: number,
    input: PriceRequestsInput,
    call: Call,
  ): Promise<RequestPrice> {
    if (input.authMode === 'none') return FREE;
    if (input.authMode === 'subscription') {
      const estimated = this.atModelRates(request, index, call);
      if (estimated !== null) return estimated;
    }
    const routeId = request.provider ?? input.route;
    const provider = routeId === null ? null : await this.options.registry.provider(routeId);
    // No row, or a row with no URL on this box: nothing here says where the
    // request went, so nobody can be asked what it cost.
    if (provider?.baseURL == null) return UNPRICED;
    const route: PricedRoute = { id: provider.id, baseURL: provider.baseURL };
    const key = call.keys.get(providerKeyEnv(route.id));
    if (key === undefined || key === '') return FREE;

    if (request.responseId !== null) {
      const charged = await this.charged(route, key, request.responseId, call);
      if (charged !== null) return { costUsd: charged, costSource: 'charged' };
    }
    const model = request.answeredModel ?? request.model;
    if (model === null || request.error !== null) return UNPRICED;
    const table = await this.rateTable(route, key, call);
    const rates = table?.get(model);
    const estimated = rates === undefined ? null : priceAtRates(request, rates);
    return estimated === null ? UNPRICED : { costUsd: estimated, costSource: 'estimated' };
  }

  private async charged(
    route: PricedRoute,
    key: string,
    responseId: string,
    call: Call,
  ): Promise<number | null> {
    const url = endpoint(route, `generation?id=${encodeURIComponent(responseId)}`);
    for (let attempt = 0; ; attempt += 1) {
      const reply = await this.get(url, key, call);
      if (reply?.status === 200) return chargeOf(reply.body);
      if (call.signal?.aborted === true) return null;
      // A 401, 402 or 400 will not change by asking again.
      const worthAsking =
        reply === null || reply.status === 404 || reply.status === 429 || reply.status >= 500;
      if (!worthAsking || call.stoppedWaiting.has(route.id)) return null;
      const wait = this.limits.notYetDelaysMs.at(attempt);
      if (wait === undefined) {
        call.stoppedWaiting.add(route.id);
        return null;
      }
      if (this.now() + wait >= call.deadline) return null;
      await this.sleep(wait, call.signal);
    }
  }

  private rateTable(route: PricedRoute, key: string, call: Call): Promise<RateTable | null> {
    const inCall = call.rateTables.get(route.id);
    if (inCall !== undefined) return inCall;
    const cached = this.rateCache.get(route.id);
    const table =
      cached !== undefined && this.now() - cached.at < this.limits.ratesTtlMs
        ? Promise.resolve(cached.table)
        : this.get(endpoint(route, 'models'), key, call).then((reply) => {
            const read = reply?.status === 200 ? rateTableOf(reply.body) : null;
            if (read !== null) this.rateCache.set(route.id, { at: this.now(), table: read });
            return read;
          });
    call.rateTables.set(route.id, table);
    return table;
  }

  private async get(
    url: string,
    key: string,
    call: Call,
  ): Promise<{ status: number; body: unknown } | null> {
    const remaining = call.deadline - this.now();
    if (remaining <= 0 || call.signal?.aborted === true) return null;
    const timeout = AbortSignal.timeout(Math.min(this.limits.requestTimeoutMs, remaining));
    const signal = call.signal === undefined ? timeout : AbortSignal.any([timeout, call.signal]);
    try {
      const response = await this.fetch(url, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch((error: unknown) => {
          this.options.logger?.debug(
            { err: error, path: pathOf(url) },
            'pricing.body_cancel_failed',
          );
        });
        // The status is the answer the caller reads; the line says which lookup it was.
        this.options.logger?.debug(
          { path: pathOf(url), status: response.status },
          'pricing.lookup_refused',
        );
        return { status: response.status, body: null };
      }
      const body: unknown = await response.json();
      return { status: response.status, body };
    } catch (error: unknown) {
      // No price, as before — the request lands unpriced — but never without a reason.
      this.options.logger?.warn({ err: error, path: pathOf(url) }, 'pricing.lookup_failed');
      return null;
    }
  }
}

// A lookup's host and path for its line — never its query or a credential in the URL.
function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    // silent-catch-ok: URL parse probe — the label says the url did not parse
    return '(unparsable url)';
  }
}
