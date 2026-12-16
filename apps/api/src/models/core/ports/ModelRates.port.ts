// Model rates (CR-14): what a model id is priced at when a request on it ran on a subscription —
// the operator's override, else the reviewed snapshot's row, else none — and the Providers page's
// read, save and clear of an override. `RouteRequestPricer` asks `ratesFor` once per price call;
// the routes ask the rest.

import type { ModelRateOrigin, ModelTokenRates } from '@rogo/api-schemas';

import type { SnapshotRateRow, StoredRateOverride } from '../domain/model-rates.js';
import type { TokenRates } from '../domain/request-cost.js';

// Why a batch could not be answered. Never "no rates": a model with none is simply absent.
export type ModelRatesFailure = 'timeout' | 'aborted' | 'store_failed' | 'corrupt';

export type ModelRatesAnswer =
  // Frozen: the batch's rates by exact model id; a model with none is absent.
  | { readonly ok: true; readonly byModel: ReadonlyMap<string, TokenRates> }
  | { readonly ok: false; readonly reason: ModelRatesFailure };

export interface ModelRateView {
  readonly model: string;
  readonly effective: ModelTokenRates | null;
  readonly origin: ModelRateOrigin;
  readonly snapshot: SnapshotRateRow | null;
  readonly override: StoredRateOverride | null;
  readonly needed: boolean;
}

export interface ModelRateList {
  readonly rows: readonly ModelRateView[];
  readonly snapshotValid: boolean;
}

export interface ModelRateChange {
  readonly row: ModelRateView;
  // Whether an override was there before the save or the clear.
  readonly existed: boolean;
}

export interface IModelRates {
  // One bounded read of the overrides for these models, over the snapshot. A failure, an abort or
  // an answer later than `timeoutMs` is `{ ok: false }`, never an empty answer.
  ratesFor(
    models: readonly string[],
    options: { readonly signal?: AbortSignal; readonly timeoutMs: number },
  ): Promise<ModelRatesAnswer>;
  // Every model that is needed, in the snapshot or overridden, whether or not a provider row
  // names it.
  list(): Promise<ModelRateList>;
  set(model: string, rates: ModelTokenRates, by: string): Promise<ModelRateChange>;
  clear(model: string): Promise<ModelRateChange>;
}

let _impl: IModelRates | undefined;

export function registerModelRates(impl: IModelRates): void {
  _impl = impl;
}

export function getModelRates(): IModelRates {
  if (!_impl) {
    throw new Error('IModelRates not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetModelRates(): void {
  _impl = undefined;
}
