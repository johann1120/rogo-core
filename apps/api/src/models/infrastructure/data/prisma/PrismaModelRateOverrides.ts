// Model rate overrides in Postgres (CR-14): `models.model_rate_overrides`, one row per exact model
// id. Rates go in as decimal strings and come out as canonical ones (`toFixed` at the value's own
// scale, never the exponent form and never rounded), so what was saved is read back digit for
// digit; a row that does not decode fails the whole read. No cache: every read reaches the table.
//
// A save or a clear is one write in one interactive transaction, bounded in time:
//   - acquisition: a connection and a transaction within `maxWait` (2 s), or Prisma throws and
//     nothing is sent;
//   - execution: `lock_timeout` 2 s and `statement_timeout` 3 s, each its own `SET LOCAL` (Prisma
//     sends one statement per raw call), then the write, all within `timeout` (5 s) — or the
//     transaction is rolled back and its commit refused.
// So the call answers within 7 s, and on any timeout it throws with nothing written: the only
// commit is the callback's own completion inside `timeout`, so none can land after the throw.
// `SET LOCAL` ends with the transaction, and the pooled connection goes back at its defaults.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { ModelTokenRates } from '@rogo/api-schemas';

import { type StoredRateOverride, tokenRateOf } from '../../../core/domain/model-rates.js';
import {
  type IModelRateOverrides,
  ModelRateOverrideCorruptError,
} from '../../../core/ports/ModelRateOverrides.port.js';

export const WRITE_MAX_WAIT_MS = 2000;
export const WRITE_TIMEOUT_MS = 5000;

interface Row {
  readonly model: string;
  readonly prompt: Prisma.Decimal;
  readonly completion: Prisma.Decimal;
  readonly cacheRead: Prisma.Decimal | null;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

function rate(model: string, value: Prisma.Decimal): string {
  const decoded = tokenRateOf(value.toFixed(value.decimalPlaces()));
  if (decoded === null) throw new ModelRateOverrideCorruptError(model);
  return decoded;
}

function decode(row: Row): StoredRateOverride {
  return {
    model: row.model,
    prompt: rate(row.model, row.prompt),
    completion: rate(row.model, row.completion),
    cacheRead: row.cacheRead === null ? null : rate(row.model, row.cacheRead),
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  };
}

export class PrismaModelRateOverrides implements IModelRateOverrides {
  constructor(private readonly prisma: PrismaClient) {}

  async read(
    models: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, StoredRateOverride>> {
    options.signal?.throwIfAborted();
    if (models.length === 0) return new Map();
    const rows = await this.prisma.modelRateOverride.findMany({
      where: { model: { in: [...models] } },
    });
    options.signal?.throwIfAborted();
    return new Map(rows.map((row) => [row.model, decode(row)]));
  }

  async all(): Promise<StoredRateOverride[]> {
    const rows = await this.prisma.modelRateOverride.findMany({ orderBy: { model: 'asc' } });
    return rows.map((row) => decode(row));
  }

  set(model: string, rates: ModelTokenRates, by: string): Promise<{ existed: boolean }> {
    const data = {
      prompt: rates.prompt,
      completion: rates.completion,
      cacheRead: rates.cacheRead,
      updatedBy: by,
    };
    return this.bounded(async (tx) => {
      const before = await tx.modelRateOverride.findUnique({
        where: { model },
        select: { model: true },
      });
      await tx.modelRateOverride.upsert({
        where: { model },
        create: { model, ...data },
        update: data,
      });
      return { existed: before !== null };
    });
  }

  clear(model: string): Promise<{ existed: boolean }> {
    return this.bounded(async (tx) => {
      const { count } = await tx.modelRateOverride.deleteMany({ where: { model } });
      return { existed: count > 0 };
    });
  }

  private bounded<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '2s'");
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3s'");
        return await write(tx);
      },
      { maxWait: WRITE_MAX_WAIT_MS, timeout: WRITE_TIMEOUT_MS },
    );
  }
}
