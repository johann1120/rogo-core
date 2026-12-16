// Setting overrides in Postgres (_plans/settings-registry/settings-registry.md, 2.3): one
// `setting_overrides` row per (key, scope level, scope id), global with a NULL scope id — the
// unique index is NULLS NOT DISTINCT, so global holds one row per key too. Every set and reset
// writes its before/after to `event_log` (entity type `setting`) in the same transaction. The
// whole table is read at once and cached per process for 30 s, dropped on this process's own
// write, as Model uses do: the api sees its change at once, another process within 30 s.
//
// A setting its own feature writes (`ownWriter`, 6.1) is written on that feature's transaction
// with `setOverrideInTx` / `resetOverrideInTx` (the same row and history), and the feature drops
// this cache after its commit through `invalidate()`.

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { Prisma, type PrismaClient } from '@prisma/client';

import {
  appendEventIn,
  type EventLogTx,
} from '../../../../shared/infrastructure/data/prisma/PrismaEventLog.js';

import type {
  SettingChange,
  SettingOverride,
  SettingScope,
} from '../../../core/domain/settings/setting.js';
import type { ISettingOverrides } from '../../../core/ports/SettingOverrides.port.js';

const CACHE_MS = 30_000;

export interface PrismaSettingOverridesOptions {
  readonly cacheMs?: number;
  readonly now?: () => number;
}

type Tx = Prisma.TransactionClient;
// What a set or a reset writes: the override row and its history line (`event_log`). The seed
// passes its own transaction (`prisma/seed-assignments.ts`, mvp-rework 09).
export type SettingWriteTx = Pick<Tx, 'settingOverride'> & EventLogTx;

// The value as Postgres keeps it: what a JSON round trip leaves. `undefined` has no JSON form.
function asJson(value: unknown): unknown {
  if (value === undefined) throw new TypeError('setting_overrides: a value cannot be undefined');
  // A JSON round trip, not a clone: a Date becomes its string, an undefined property goes.
  const text = JSON.stringify(value);
  return JSON.parse(text) as unknown;
}

// A JSON null is stored as JSON `null`, never as SQL NULL (the column is NOT NULL).
function jsonInput(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

function scopeOf(level: string, id: string | null): SettingScope {
  if (level === 'global') return { level: 'global', id: null };
  if ((level === 'customer' || level === 'repository') && id !== null) return { level, id };
  // The table's CHECKs make this unreachable.
  throw new Error(`setting_overrides: unknown scope ${level}/${String(id)}`);
}

async function record(
  tx: SettingWriteTx,
  eventType: 'setting.set' | 'setting.reset',
  change: SettingChange,
): Promise<void> {
  await appendEventIn(tx, 'platform/setting/global', {
    eventId: randomUUID(),
    eventType,
    entityType: 'setting',
    entityId: null,
    changeRequestId: null,
    correlationId: null,
    userId: change.changedBy,
    eventData: {
      key: change.key,
      scopeLevel: change.scope.level,
      scopeId: change.scope.id,
      before: change.before,
      after: change.after,
    },
    occurredAt: change.changedAt,
  });
}

// A stored row as the domain reads it. Exported for a feature's own reader of its setting
// (`dispatch/acts.ts`, 6.1), which reads the rows uncached.
export function overrideOf(row: {
  key: string;
  scopeLevel: string;
  scopeId: string | null;
  value: unknown;
  changedBy: string;
  changedAt: Date;
}): SettingOverride {
  return {
    key: row.key,
    scope: scopeOf(row.scopeLevel, row.scopeId),
    value: row.value,
    changedBy: row.changedBy,
    changedAt: row.changedAt,
  };
}

// Prisma's compound-unique `where` cannot take a NULL scope id, so the row is found with
// `findFirst` inside the transaction; two racing first sets meet the unique index, and the second
// fails rather than adding a row.
function existing(tx: SettingWriteTx, key: string, scope: SettingScope) {
  return tx.settingOverride.findFirst({
    where: { key, scopeLevel: scope.level, scopeId: scope.id },
  });
}

// A set on a transaction the caller owns, with its history row: what `set` does, for a feature
// that writes its own setting together with rows of its own (`ownWriter`, 6.1). Null when the
// stored value is already equal (nothing written). The caller drops the cache after its commit
// (`invalidate`).
export async function setOverrideInTx(
  tx: SettingWriteTx,
  key: string,
  scope: SettingScope,
  value: unknown,
  by: string,
): Promise<SettingChange | null> {
  const after = asJson(value);
  const row = await existing(tx, key, scope);
  if (row !== null && isDeepStrictEqual(row.value, after)) return null;
  const changedAt = new Date();
  const data = { value: jsonInput(after), changedBy: by, changedAt };
  await (row === null
    ? tx.settingOverride.create({
        data: { key, scopeLevel: scope.level, scopeId: scope.id, ...data },
      })
    : tx.settingOverride.update({ where: { id: row.id }, data }));
  const made: SettingChange = {
    key,
    scope,
    before: row === null ? null : row.value,
    after,
    changedBy: by,
    changedAt,
  };
  await record(tx, 'setting.set', made);
  return made;
}

// A reset on a transaction the caller owns, with its history row. Null when there was none.
export async function resetOverrideInTx(
  tx: Tx,
  key: string,
  scope: SettingScope,
  by: string,
): Promise<SettingChange | null> {
  const row = await existing(tx, key, scope);
  if (row === null) return null;
  await tx.settingOverride.delete({ where: { id: row.id } });
  const made: SettingChange = {
    key,
    scope,
    before: row.value,
    after: null,
    changedBy: by,
    changedAt: new Date(),
  };
  await record(tx, 'setting.reset', made);
  return made;
}

export class PrismaSettingOverrides implements ISettingOverrides {
  private cache: { at: number; rows: readonly SettingOverride[] } | null = null;
  private readonly cacheMs: number;
  private readonly now: () => number;

  constructor(
    private readonly prisma: PrismaClient,
    options: PrismaSettingOverridesOptions = {},
  ) {
    this.cacheMs = options.cacheMs ?? CACHE_MS;
    this.now = options.now ?? Date.now;
  }

  async list(options?: { fresh?: boolean }): Promise<readonly SettingOverride[]> {
    if (options?.fresh === true) this.invalidate();
    if (this.cache !== null && this.now() - this.cache.at < this.cacheMs) return this.cache.rows;
    const stored = await this.prisma.settingOverride.findMany({
      orderBy: [{ key: 'asc' }, { scopeLevel: 'asc' }, { scopeId: 'asc' }],
    });
    const rows = stored.map((row) => overrideOf(row));
    this.cache = { at: this.now(), rows };
    return rows;
  }

  // Drops the cached read: a feature that wrote its own setting on its own transaction calls it
  // after the commit, as `set` and `reset` do after theirs.
  invalidate(): void {
    this.cache = null;
  }

  async set(
    key: string,
    scope: SettingScope,
    value: unknown,
    by: string,
  ): Promise<SettingChange | null> {
    const change = await this.prisma.$transaction((tx) =>
      setOverrideInTx(tx, key, scope, value, by),
    );
    if (change !== null) this.invalidate();
    return change;
  }

  async reset(key: string, scope: SettingScope, by: string): Promise<SettingChange | null> {
    const change = await this.prisma.$transaction((tx) => resetOverrideInTx(tx, key, scope, by));
    if (change !== null) this.invalidate();
    return change;
  }

  // Rides `@@index([entityType, entityId])` on its first column; the key is matched in
  // `event_data` (Prisma has no `in` on a JSON path, so one `equals` per key).
  async history(keys: readonly string[], limit: number): Promise<readonly SettingChange[]> {
    if (keys.length === 0 || limit <= 0) return [];
    const rows = await this.prisma.eventLog.findMany({
      where: {
        entityType: 'setting',
        OR: keys.map((key) => ({ eventData: { path: ['key'], equals: key } })),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((row): SettingChange => {
      const data = (row.eventData ?? {}) as {
        key: string;
        scopeLevel: string;
        scopeId: string | null;
        before?: unknown;
        after?: unknown;
      };
      return {
        key: data.key,
        scope: scopeOf(data.scopeLevel, data.scopeId),
        before: data.before ?? null,
        after: data.after ?? null,
        changedBy: row.userId ?? '',
        changedAt: row.createdAt,
      };
    });
  }
}
