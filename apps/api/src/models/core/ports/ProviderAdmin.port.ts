import type {
  ModelEntryPatch,
  NewModelEntry,
  NewProvider,
  ProviderPatch,
} from '../domain/providers/changes.js';
import type { ModelEntryRecord, ProviderRecord } from '../domain/providers/provider.js';

// Editing providers and model entries (_plans/llm-provider-design/design.md,
// D2, D3, D15) — the write side of the rows `IProviderRegistry` reads for a
// run. Every write records what it changed as `event_log` rows (who, before,
// after) in the same transaction as the change (`domain/providers/changes.ts`),
// so a change that is not recorded did not happen. Nothing is ever deleted: a
// provider or an entry is disabled.
//
// What D15 refuses because of the agents (a family edit on a used entry, a
// relabel that names two agents alike) is the caller's to check first
// (`domain/providers/edit-rules.ts`); this port writes what it is handed.

// An entry with the number of agents that run it: its family is fixed from
// the first (D15).
export interface ModelEntryView extends ModelEntryRecord {
  readonly agentCount: number;
}

export interface ProviderView extends ProviderRecord {
  readonly entries: readonly ModelEntryView[];
}

// One recorded change to a provider or one of its entries, as stored:
// `data` is `{ providerId, entryId?, before, after }`.
export interface ProviderChangeRow {
  readonly id: string;
  readonly eventType: string;
  readonly at: Date;
  readonly userId: string | null;
  readonly data: Record<string, unknown>;
}

// A provider id is unique and never changes.
export class ProviderTakenError extends Error {
  constructor(id: string) {
    super(`A provider with id '${id}' already exists: edit that one, or pick another id.`);
    this.name = 'ProviderTakenError';
  }
}

// Provider and served name identify an entry.
export class ModelEntryTakenError extends Error {
  constructor(providerId: string, servedName: string) {
    super(
      `Provider '${providerId}' already has an entry for '${servedName}': edit that one. ` +
        `Provider and served name identify an entry.`,
    );
    this.name = 'ModelEntryTakenError';
  }
}

export interface IProviderAdmin {
  // Every provider with its entries, in no promised order.
  list(): Promise<ProviderView[]>;
  findProvider(id: string): Promise<ProviderView | null>;
  findEntry(id: string): Promise<ModelEntryView | null>;
  // `by` is who made the change, as `actorId` records it.
  createProvider(input: NewProvider, by: string): Promise<ProviderView>;
  updateProvider(id: string, patch: ProviderPatch, by: string): Promise<ProviderView>;
  createEntry(input: NewModelEntry, by: string): Promise<ModelEntryView>;
  updateEntry(id: string, patch: ModelEntryPatch, by: string): Promise<ModelEntryView>;
  // The provider's changes and its entries', newest first, at most `limit`.
  history(providerId: string, limit: number): Promise<ProviderChangeRow[]>;
}

let _impl: IProviderAdmin | undefined;

export function registerProviderAdmin(impl: IProviderAdmin): void {
  _impl = impl;
}

export function getProviderAdmin(): IProviderAdmin {
  if (!_impl) {
    throw new Error('IProviderAdmin not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetProviderAdmin(): void {
  _impl = undefined;
}
