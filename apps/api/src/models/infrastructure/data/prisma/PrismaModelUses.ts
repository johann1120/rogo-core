// Model uses in Postgres (_plans/jev/jev-pilots-implementation.md 2.10): one `model_uses` row per
// use an operator (or the seed) chose a model for. The entries are read through the provider
// registry, so a use answers the same records a run does; a disabled entry is left out. Cached
// per process for 30 s — `decide()` reads its model on every call — and dropped on this
// process's own `set`, so the api sees a change at once and the worker within 30 s.

import type { PrismaClient } from '@prisma/client';
import { getLogger } from '../../../../logger.js';
import type { ModelEntryRecord } from '../../../core/domain/providers/provider.js';
import { modelUse } from '../../../core/model-uses/catalog.js';
import type {
  IModelUses,
  ModelUse,
  ModelUseChoice,
  StoredModelUse,
} from '../../../core/ports/ModelUses.port.js';
import type { IProviderRegistry } from '../../../core/ports/ProviderRegistry.port.js';

const CACHE_MS = 30_000;

export interface PrismaModelUsesOptions {
  readonly registry: Pick<IProviderRegistry, 'entryById'>;
  readonly cacheMs?: number;
  readonly now?: () => number;
}

export class PrismaModelUses implements IModelUses {
  private cache: { at: number; rows: ReadonlyMap<string, StoredModelUse> } | null = null;
  private readonly cacheMs: number;
  private readonly now: () => number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: PrismaModelUsesOptions,
  ) {
    this.cacheMs = options.cacheMs ?? CACHE_MS;
    this.now = options.now ?? Date.now;
  }

  // Every row the catalog knows, by use; a row it does not know is ignored, and said so.
  private async rows(): Promise<ReadonlyMap<string, StoredModelUse>> {
    if (this.cache !== null && this.now() - this.cache.at < this.cacheMs) return this.cache.rows;
    const stored = await this.prisma.modelUse.findMany();
    const rows = new Map<string, StoredModelUse>();
    for (const row of stored) {
      if (modelUse(row.useId) === null) {
        getLogger().warn(
          { useId: row.useId },
          'model_uses: a row for a use the catalog does not know',
        );
        continue;
      }
      rows.set(row.useId, {
        ...(row.inactiveReason == null ? {} : { inactiveReason: row.inactiveReason }),
        entryId: row.entryId,
        fallbackEntryIds: row.fallbackEntryIds,
        updatedBy: row.updatedBy,
        updatedAt: row.updatedAt,
      });
    }
    this.cache = { at: this.now(), rows };
    return rows;
  }

  private async usable(id: string): Promise<ModelEntryRecord | null> {
    const found = await this.options.registry.entryById(id);
    return found === null || found.entry.disabled ? null : found.entry;
  }

  async get(useId: string): Promise<ModelUse> {
    const rows = await this.rows();
    const row = rows.get(useId);
    if (row === undefined) return { entry: null, fallbacks: [] };
    if (row.inactiveReason !== undefined)
      return { entry: null, fallbacks: [], inactiveReason: row.inactiveReason };
    const entry = row.entryId === null ? null : await this.usable(row.entryId);
    const fallbacks = await Promise.all(row.fallbackEntryIds.map((id) => this.usable(id)));
    return { entry, fallbacks: fallbacks.filter((e): e is ModelEntryRecord => e !== null) };
  }

  async read(useId: string): Promise<StoredModelUse | null> {
    const rows = await this.rows();
    return rows.get(useId) ?? null;
  }

  async set(useId: string, choice: ModelUseChoice, by: string): Promise<void> {
    const data = {
      entryId: choice.entryId,
      fallbackEntryIds: [...choice.fallbackEntryIds],
      updatedBy: by,
      inactiveReason: null,
    };
    await this.prisma.modelUse.upsert({
      where: { useId },
      create: { useId, ...data },
      update: data,
    });
    this.cache = null;
  }

  async naming(entryId: string): Promise<string[]> {
    // Read through, never the cache: a disable is refused on what is stored now.
    const rows = await this.prisma.modelUse.findMany({
      where: { inactiveReason: null, OR: [{ entryId }, { fallbackEntryIds: { has: entryId } }] },
      select: { useId: true },
      orderBy: { useId: 'asc' },
    });
    return rows.map((row) => row.useId).filter((useId) => modelUse(useId) !== null);
  }
}
