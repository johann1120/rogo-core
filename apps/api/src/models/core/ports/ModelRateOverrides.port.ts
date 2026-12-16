// Model rate overrides (CR-14): an operator's rates for one exact model id, over the reviewed
// snapshot's (`models.model_rate_overrides`). One row per model. Read fresh on every call — no
// cache — so the next price call after a save or a clear prices with it, in the api and the worker
// alike.

import type { ModelTokenRates } from '@rogo/api-schemas';

import type { StoredRateOverride } from '../domain/model-rates.js';

// A stored row that does not decode as rates: the whole read fails, never a partial answer.
export class ModelRateOverrideCorruptError extends Error {
  constructor(readonly model: string) {
    super(`model rate override '${model}' does not decode as rates`);
    this.name = 'ModelRateOverrideCorruptError';
  }
}

export interface IModelRateOverrides {
  // The overrides of these models that exist, by model id. Throws on a row it cannot decode, or
  // when the signal is already aborted.
  read(
    models: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ReadonlyMap<string, StoredRateOverride>>;
  // Every override, for the Providers page.
  all(): Promise<StoredRateOverride[]>;
  // A complete upsert: every rate replaced, `by` the actor id of whoever saved it. `existed` says
  // whether a row was there before.
  set(model: string, rates: ModelTokenRates, by: string): Promise<{ existed: boolean }>;
  // Deletes the model's row; a model with none is a no-op (`existed: false`).
  clear(model: string): Promise<{ existed: boolean }>;
}

let _impl: IModelRateOverrides | undefined;

export function registerModelRateOverrides(impl: IModelRateOverrides): void {
  _impl = impl;
}

export function getModelRateOverrides(): IModelRateOverrides {
  if (!_impl) {
    throw new Error('IModelRateOverrides not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetModelRateOverrides(): void {
  _impl = undefined;
}
