// The model-rates service (CR-14): the reviewed snapshot and the operator's overrides, composed
// by injection, for the pricer and the Providers page. Each `ratesFor` reads the overrides once,
// bounded by its `timeoutMs` and the caller's signal, and answers one frozen map; nothing is kept
// between calls, so a save or a clear prices the very next call, in the api and the worker alike.
// A read that fails, is aborted or answers late is a failure, never an empty answer: the caller
// then leaves those requests to the route path, and an answer that arrives later is discarded.

import type { ModelTokenRates } from '@rogo/api-schemas';

import {
  effectiveRates,
  frozenRates,
  type SnapshotRateRow,
  type StoredRateOverride,
  toTokenRates,
} from '../domain/model-rates.js';
import type { TokenRates } from '../domain/request-cost.js';
import {
  type IModelRateOverrides,
  ModelRateOverrideCorruptError,
} from '../ports/ModelRateOverrides.port.js';
import type {
  IModelRates,
  ModelRateChange,
  ModelRateList,
  ModelRatesAnswer,
  ModelRatesFailure,
  ModelRateView,
} from '../ports/ModelRates.port.js';
import type { IRatesSnapshot } from '../ports/RatesSnapshot.port.js';

export interface ModelRatesServiceOptions {
  readonly snapshot: IRatesSnapshot;
  readonly overrides: IModelRateOverrides;
  // The models the catalog runs on a subscription that reports no USD figure (`neededRateModels`).
  readonly neededModels: readonly string[];
  readonly now?: () => number;
}

class LateRead extends Error {
  constructor(readonly reason: ModelRatesFailure) {
    super(`model rates: the override read ended ${reason}`);
  }
}

// The read, or a rejection the moment the signal aborts — whichever comes first. The read itself
// may finish later; its answer is then dropped.
function raced<T>(
  work: Promise<T>,
  signal: AbortSignal,
  reason: () => ModelRatesFailure,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new LateRead(reason()));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function failureOf(error: unknown): ModelRatesFailure {
  if (error instanceof LateRead) return error.reason;
  if (error instanceof ModelRateOverrideCorruptError) return 'corrupt';
  return 'store_failed';
}

export class ModelRatesService implements IModelRates {
  private readonly now: () => number;
  private readonly needed: ReadonlySet<string>;

  constructor(private readonly options: ModelRatesServiceOptions) {
    this.now = options.now ?? Date.now;
    this.needed = new Set(options.neededModels);
  }

  async ratesFor(
    models: readonly string[],
    options: { readonly signal?: AbortSignal; readonly timeoutMs: number },
  ): Promise<ModelRatesAnswer> {
    if (options.signal?.aborted === true) return { ok: false, reason: 'aborted' };
    if (options.timeoutMs <= 0) return { ok: false, reason: 'timeout' };
    const started = this.now();
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const signal =
      options.signal === undefined ? deadline : AbortSignal.any([deadline, options.signal]);
    const reason = (): ModelRatesFailure =>
      options.signal?.aborted === true ? 'aborted' : 'timeout';
    let overrides: ReadonlyMap<string, StoredRateOverride>;
    try {
      const read = this.options.overrides.read(models, { signal });
      overrides = await raced(read, signal, reason);
    } catch (error) {
      return { ok: false, reason: failureOf(error) };
    }
    // An answer past its time is not used, even when it arrived whole.
    if (signal.aborted || this.now() - started > options.timeoutMs) {
      return { ok: false, reason: reason() };
    }
    const snapshot = this.snapshotRows();
    const byModel: [string, TokenRates][] = [];
    for (const model of models) {
      const { rates } = effectiveRates(snapshot.get(model), overrides.get(model));
      if (rates !== null) byModel.push([model, toTokenRates(rates)]);
    }
    return { ok: true, byModel: frozenRates(byModel) };
  }

  async list(): Promise<ModelRateList> {
    const read = this.options.snapshot.read();
    const snapshot = new Map(read.rows.map((row) => [row.model, row]));
    const stored = await this.options.overrides.all();
    const overrides = new Map(stored.map((row) => [row.model, row]));
    const models = new Set([...this.needed, ...snapshot.keys(), ...overrides.keys()]);
    return {
      rows: [...models]
        .toSorted((a, b) => a.localeCompare(b))
        .map((model) => this.view(model, snapshot.get(model), overrides.get(model))),
      snapshotValid: read.valid,
    };
  }

  async set(model: string, rates: ModelTokenRates, by: string): Promise<ModelRateChange> {
    const { existed } = await this.options.overrides.set(model, rates, by);
    return { row: await this.current(model), existed };
  }

  async clear(model: string): Promise<ModelRateChange> {
    const { existed } = await this.options.overrides.clear(model);
    return { row: await this.current(model), existed };
  }

  private snapshotRows(): ReadonlyMap<string, SnapshotRateRow> {
    return new Map(this.options.snapshot.read().rows.map((row) => [row.model, row]));
  }

  // The model as it stands after a write: read back, not assumed.
  private async current(model: string): Promise<ModelRateView> {
    const overrides = await this.options.overrides.read([model]);
    return this.view(model, this.snapshotRows().get(model), overrides.get(model));
  }

  private view(
    model: string,
    snapshot: SnapshotRateRow | undefined,
    override: StoredRateOverride | undefined,
  ): ModelRateView {
    const effective = effectiveRates(snapshot, override);
    return {
      model,
      effective: effective.rates,
      origin: effective.origin,
      snapshot: snapshot ?? null,
      override: override ?? null,
      needed: this.needed.has(model),
    };
  }
}
