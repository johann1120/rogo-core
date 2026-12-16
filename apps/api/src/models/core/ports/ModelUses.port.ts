// Model uses (_plans/jev/jev-pilots-implementation.md 2.10): a named place in Rogo that calls a
// model directly, not through an agent — `decide.park_triage`, … — with the model entry it calls
// and the fallbacks tried after it, in order, chosen on the Model uses admin page as an agent's
// model and "Fall back to" are.
//
// Decide reads its purposes' models here (1.3). The uses themselves are code
// (`core/model-uses/catalog.ts`); a row is one use's choice (`model_uses`).

import type { ModelEntryRecord } from '../domain/providers/provider.js';

export interface ModelUse {
  readonly inactiveReason?: string;
  // The entry the use calls first; null when none is set (the use reaches no model).
  readonly entry: ModelEntryRecord | null;
  // Tried in order, once each, after the entry fails. Disabled entries are left out, the entry's
  // included.
  readonly fallbacks: readonly ModelEntryRecord[];
}

export interface ModelUseChoice {
  readonly entryId: string | null;
  readonly fallbackEntryIds: readonly string[];
}

// A use's choice as stored: entry ids, disabled ones included, and who chose it when.
export interface StoredModelUse extends ModelUseChoice {
  readonly inactiveReason?: string;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

export interface IModelUses {
  // A use's model and fallbacks; `{ entry: null, fallbacks: [] }` for a use nothing is set for.
  get(useId: string): Promise<ModelUse>;
  // The choice as stored, for the admin page; null when nothing was ever set.
  read(useId: string): Promise<StoredModelUse | null>;
  // `by`: the actor id of whoever chose it.
  set(useId: string, choice: ModelUseChoice, by: string): Promise<void>;
  // The uses that name this entry, as their model or a fallback: what disabling it would break.
  naming(entryId: string): Promise<string[]>;
}

let _impl: IModelUses | undefined;

export function registerModelUses(impl: IModelUses): void {
  _impl = impl;
}

export function getModelUses(): IModelUses {
  if (!_impl) {
    throw new Error('IModelUses not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetModelUses(): void {
  _impl = undefined;
}
