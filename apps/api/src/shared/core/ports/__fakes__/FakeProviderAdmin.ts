import {
  changeData,
  editEntry,
  editProvider,
  entryCreated,
  inRungOrder,
  type ModelEntryPatch,
  type NewModelEntry,
  type NewProvider,
  type ProviderChange,
  type ProviderPatch,
  providerCreated,
} from '../../../../models/core/domain/providers/changes.js';
import type {
  ModelEntryRecord,
  ProviderRecord,
} from '../../../../models/core/domain/providers/provider.js';
import {
  type IProviderAdmin,
  ModelEntryTakenError,
  type ModelEntryView,
  type ProviderChangeRow,
  ProviderTakenError,
  type ProviderView,
} from '../../../../models/core/ports/ProviderAdmin.port.js';

import { fakeUuid, type InMemoryStore } from './store.js';

// The rows the editor writes. A `FakeProviderRegistry` is one: handed the
// registry a test routes through, an edit here is what the next `route()`
// sees, as one database behind both adapters would give.
export interface ProviderRowsHolder {
  providers: ProviderRecord[];
  entries: ModelEntryRecord[];
}

// The editor over rows held in memory. Applies and records an edit through the
// same pure functions the Prisma adapter does; agents per entry are the
// store's agents naming it.
export class FakeProviderAdmin implements IProviderAdmin {
  // Every change recorded, newest first.
  readonly changes: ProviderChangeRow[] = [];

  constructor(
    private readonly rows: ProviderRowsHolder,
    private readonly store: InMemoryStore,
  ) {}

  private entryView(entry: ModelEntryRecord): ModelEntryView {
    const agentCount = [...this.store.agents.values()].filter(
      (agent) => agent.modelEntryId === entry.id,
    ).length;
    return { ...entry, agentCount };
  }

  private providerView(provider: ProviderRecord): ProviderView {
    const entries = this.rows.entries.filter((e) => e.providerId === provider.id);
    return { ...provider, entries: entries.map((e) => this.entryView(e)) };
  }

  private record(changes: readonly ProviderChange[], by: string): void {
    for (const change of changes) {
      this.changes.unshift({
        id: fakeUuid(),
        eventType: change.eventType,
        at: new Date(),
        userId: by,
        data: changeData(change),
      });
    }
  }

  list(): Promise<ProviderView[]> {
    return Promise.resolve(this.rows.providers.map((p) => this.providerView(p)));
  }

  findProvider(id: string): Promise<ProviderView | null> {
    const found = this.rows.providers.find((p) => p.id === id);
    return Promise.resolve(found === undefined ? null : this.providerView(found));
  }

  findEntry(id: string): Promise<ModelEntryView | null> {
    const found = this.rows.entries.find((e) => e.id === id);
    return Promise.resolve(found === undefined ? null : this.entryView(found));
  }

  createProvider(input: NewProvider, by: string): Promise<ProviderView> {
    if (this.rows.providers.some((p) => p.id === input.id)) {
      return Promise.reject(new ProviderTakenError(input.id));
    }
    const created: ProviderRecord = { ...input, disabled: false };
    this.rows.providers = [...this.rows.providers, created];
    this.record([providerCreated(created)], by);
    return Promise.resolve(this.providerView(created));
  }

  updateProvider(id: string, patch: ProviderPatch, by: string): Promise<ProviderView> {
    const before = this.rows.providers.find((p) => p.id === id);
    if (before === undefined) return Promise.reject(new Error(`provider '${id}' not found`));
    const { set, changes } = editProvider(before, patch);
    const after: ProviderRecord = { ...before, ...set };
    this.rows.providers = this.rows.providers.map((p) => (p.id === id ? after : p));
    this.record(changes, by);
    return Promise.resolve(this.providerView(after));
  }

  createEntry(input: NewModelEntry, by: string): Promise<ModelEntryView> {
    const taken = this.rows.entries.some(
      (e) => e.providerId === input.providerId && e.servedName === input.servedName,
    );
    if (taken) return Promise.reject(new ModelEntryTakenError(input.providerId, input.servedName));
    const created: ModelEntryRecord = {
      ...input,
      id: fakeUuid(),
      levels: inRungOrder(input.levels),
      disabled: false,
    };
    this.rows.entries = [...this.rows.entries, created];
    this.record([entryCreated(created)], by);
    return Promise.resolve(this.entryView(created));
  }

  updateEntry(id: string, patch: ModelEntryPatch, by: string): Promise<ModelEntryView> {
    const before = this.rows.entries.find((e) => e.id === id);
    if (before === undefined) return Promise.reject(new Error(`model entry ${id} not found`));
    const { set, changes } = editEntry(before, patch);
    const after: ModelEntryRecord = { ...before, ...set };
    this.rows.entries = this.rows.entries.map((e) => (e.id === id ? after : e));
    this.record(changes, by);
    return Promise.resolve(this.entryView(after));
  }

  history(providerId: string, limit: number): Promise<ProviderChangeRow[]> {
    return Promise.resolve(
      this.changes.filter((c) => c.data['providerId'] === providerId).slice(0, limit),
    );
  }
}
