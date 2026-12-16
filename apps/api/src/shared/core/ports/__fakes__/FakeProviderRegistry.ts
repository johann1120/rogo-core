import type {
  ModelEntryRecord,
  ProviderRecord,
} from '../../../../models/core/domain/providers/provider.js';
import {
  entryFor,
  entryWithProvider,
  type ModelRoute,
  type ProviderRows,
  resolveModelRoute,
} from '../../../../models/core/domain/providers/route.js';
import type { IProviderRegistry } from '../../../../models/core/ports/ProviderRegistry.port.js';

// A row as a test states it: what it does not say takes the column default —
// Chat Completions, not keyed, no settings, enabled; an entry with no levels
// stated and its provider's wire.
type ProviderDefaults = 'wire' | 'keyed' | 'account' | 'settings' | 'disabled';
type EntryDefaults = 'levels' | 'wire' | 'preset' | 'settings' | 'supportedSettings' | 'disabled';
export type FakeProvider = Omit<ProviderRecord, ProviderDefaults> &
  Partial<Pick<ProviderRecord, ProviderDefaults>>;
export type FakeModelEntry = Omit<ModelEntryRecord, EntryDefaults> &
  Partial<Pick<ModelEntryRecord, EntryDefaults>>;

export function fakeProvider(row: FakeProvider): ProviderRecord {
  return {
    wire: 'chat_completions',
    keyed: false,
    account: {},
    settings: {},
    disabled: false,
    ...row,
  };
}

export function fakeEntry(row: FakeModelEntry): ModelEntryRecord {
  return {
    levels: [],
    wire: null,
    preset: null,
    settings: {},
    supportedSettings: null,
    disabled: false,
    ...row,
  };
}

// The registry over rows held in memory. Resolves through the same pure
// function the Prisma adapter does, so a test sees the routes a database with
// these rows would give.
export class FakeProviderRegistry implements IProviderRegistry {
  providers: ProviderRecord[];
  entries: ModelEntryRecord[];

  constructor(
    rows: { providers?: readonly FakeProvider[]; entries?: readonly FakeModelEntry[] } = {},
  ) {
    this.providers = (rows.providers ?? []).map((row) => fakeProvider(row));
    this.entries = (rows.entries ?? []).map((row) => fakeEntry(row));
  }

  private rows(): ProviderRows {
    return { providers: this.providers, entries: this.entries };
  }

  route(model: string): Promise<ModelRoute> {
    try {
      return Promise.resolve(resolveModelRoute(this.rows(), model));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  provider(id: string): Promise<ProviderRecord | null> {
    return Promise.resolve(this.providers.find((p) => p.id === id) ?? null);
  }

  entry(model: string): Promise<ModelEntryRecord | null> {
    return Promise.resolve(entryFor(this.rows(), model));
  }

  entryById(id: string): Promise<{ entry: ModelEntryRecord; provider: ProviderRecord } | null> {
    return Promise.resolve(entryWithProvider(this.rows(), id));
  }

  list(): Promise<ProviderRows> {
    return Promise.resolve(this.rows());
  }
}
