// Model rate overrides in memory, as the Prisma adapter keeps them: one row per exact model id,
// a complete upsert and an idempotent clear, read fresh every call. `beforeRead` lets a spec make
// a read slow, hang or fail; `failWrites` makes set and clear throw with nothing stored. `reads`
// counts the reads, so a spec can say how many a price call made.

import type { ModelTokenRates } from '@rogo/api-schemas';

import type { StoredRateOverride } from '../../../../models/core/domain/model-rates.js';
import type { IModelRateOverrides } from '../../../../models/core/ports/ModelRateOverrides.port.js';

export class FakeModelRateOverrides implements IModelRateOverrides {
  readonly rows = new Map<string, StoredRateOverride>();
  beforeRead: ((signal: AbortSignal | undefined) => Promise<void>) | null = null;
  failWrites: Error | null = null;
  reads = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  async read(
    models: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, StoredRateOverride>> {
    this.reads += 1;
    options.signal?.throwIfAborted();
    await this.beforeRead?.(options.signal);
    const found = new Map<string, StoredRateOverride>();
    for (const model of models) {
      const row = this.rows.get(model);
      if (row !== undefined) found.set(model, { ...row });
    }
    return found;
  }

  all(): Promise<StoredRateOverride[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .map((row) => ({ ...row }))
        .toSorted((a, b) => a.model.localeCompare(b.model)),
    );
  }

  set(model: string, rates: ModelTokenRates, by: string): Promise<{ existed: boolean }> {
    if (this.failWrites !== null) return Promise.reject(this.failWrites);
    const existed = this.rows.has(model);
    this.rows.set(model, {
      model,
      prompt: rates.prompt,
      completion: rates.completion,
      cacheRead: rates.cacheRead,
      updatedBy: by,
      updatedAt: this.now(),
    });
    return Promise.resolve({ existed });
  }

  clear(model: string): Promise<{ existed: boolean }> {
    if (this.failWrites !== null) return Promise.reject(this.failWrites);
    return Promise.resolve({ existed: this.rows.delete(model) });
  }
}
