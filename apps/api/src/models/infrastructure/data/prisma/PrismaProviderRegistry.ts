import type { PrismaClient } from '@prisma/client';
import {
  type Effort,
  type EntryPreset,
  effortSchema,
  entryPresetSchema,
  entrySettingsSchema,
  type ProviderAccount,
  providerAccountSchema,
  providerSettingsSchema,
  type Wire,
  wireSchema,
} from '@rogo/api-schemas';

import {
  type EntrySettings,
  type ModelEntryRecord,
  PROVIDER_KINDS,
  type ProviderKind,
  type ProviderRecord,
  type ProviderSettings,
} from '../../../core/domain/providers/provider.js';
import {
  entryFor,
  entryWithProvider,
  type ModelRoute,
  type ProviderRows,
  resolveModelRoute,
} from '../../../core/domain/providers/route.js';
import type { IProviderRegistry } from '../../../core/ports/ProviderRegistry.port.js';

// The provider and model-entry rows behind `IProviderRegistry`
// (_plans/llm-provider-design/design.md, D2). Both tables hold a handful of
// rows, so the whole set is read at once and kept for at most `ttlMs` — a URL
// or an entry changed in one process is seen by every other within that, the
// api and the worker alike, with no restart.
export class PrismaProviderRegistry implements IProviderRegistry {
  private cached: { rows: Promise<ProviderRows>; at: number } | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  private async rows(): Promise<ProviderRows> {
    const at = this.now();
    if (this.cached === undefined || at - this.cached.at >= this.ttlMs) {
      const rows = this.read();
      this.cached = { rows, at };
      // A failed read is not kept: the next call asks the database again.
      // silent-catch-ok: evicts the failed read; the caller receives the rejection through `rows`
      rows.catch(() => {
        if (this.cached?.rows === rows) this.cached = undefined;
      });
    }
    return await this.cached.rows;
  }

  private async read(): Promise<ProviderRows> {
    const [providers, entries] = await Promise.all([
      this.prisma.provider.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.modelEntry.findMany({ orderBy: { id: 'asc' } }),
    ]);
    return {
      providers: providers.map((row) => ({
        id: row.id,
        kind: kindOf(row.kind),
        baseURL: row.baseUrl,
        wire: wireOf(row.wire),
        keyed: row.keyed,
        account: accountOf(row.account),
        settings: providerSettingsOf(row.settings),
        disabled: row.disabledAt !== null,
      })),
      entries: entries.map((row) => ({
        id: row.id,
        providerId: row.providerId,
        servedName: row.servedName,
        label: row.label,
        family: row.family,
        contextWindow: row.contextWindow,
        levels: levelsOf(row.levels),
        wire: row.wire === null ? null : wireOf(row.wire),
        preset: presetOf(row.preset),
        settings: entrySettingsOf(row.settings),
        supportedSettings: supportedOf(row.supportedSettings),
        disabled: row.disabledAt !== null,
      })),
    };
  }

  async route(model: string): Promise<ModelRoute> {
    return resolveModelRoute(await this.rows(), model);
  }

  async provider(id: string): Promise<ProviderRecord | null> {
    const { providers } = await this.rows();
    return providers.find((p) => p.id === id) ?? null;
  }

  async entry(model: string): Promise<ModelEntryRecord | null> {
    return entryFor(await this.rows(), model);
  }

  async entryById(
    id: string,
  ): Promise<{ entry: ModelEntryRecord; provider: ProviderRecord } | null> {
    return entryWithProvider(await this.rows(), id);
  }

  async list(): Promise<ProviderRows> {
    return await this.rows();
  }

  // An edit made by this process is read back by its next run, not 30 s
  // later.
  invalidate(): void {
    this.cached = undefined;
  }
}

// Written through its schema on every save; a value that no longer parses (a
// rule added since) reads as empty rather than failing every run on it.
export function providerSettingsOf(value: unknown): ProviderSettings {
  const parsed = providerSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

// A JSON list of setting keys, or null; anything else reads as null — the
// kind's whole set — rather than failing every run on the entry.
export function supportedOf(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((key): key is string => typeof key === 'string')
    ? value
    : null;
}

export function entrySettingsOf(value: unknown): EntrySettings {
  const parsed = entrySettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

// The column is checked by the database; a value outside the set is a schema
// the code does not know, and is named rather than guessed at.
export function kindOf(kind: string): ProviderKind {
  const known = PROVIDER_KINDS.find((k) => k === kind);
  if (known === undefined) throw new Error(`provider kind '${kind}' is not one this code knows`);
  return known;
}

// Written through `entryPresetSchema` on every save; a value that no longer
// parses reads as no preset rather than failing every run on the entry.
export function presetOf(value: unknown): EntryPreset | null {
  if (value === null || value === undefined) return null;
  const parsed = entryPresetSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// Written through `providerAccountSchema` on every save; a value that no
// longer parses reads as empty rather than failing every run on the provider.
export function accountOf(value: unknown): ProviderAccount {
  const parsed = providerAccountSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

// Both columns are checked by the database; a value outside the set is a
// schema the code does not know, and is named rather than guessed at.
export function wireOf(wire: string): Wire {
  const parsed = wireSchema.safeParse(wire);
  if (!parsed.success) throw new Error(`wire '${wire}' is not one this code knows`);
  return parsed.data;
}

export function levelsOf(levels: readonly string[]): Effort[] {
  return levels.map((level) => {
    const parsed = effortSchema.safeParse(level);
    if (!parsed.success) throw new Error(`effort level '${level}' is not one this code knows`);
    return parsed.data;
  });
}
