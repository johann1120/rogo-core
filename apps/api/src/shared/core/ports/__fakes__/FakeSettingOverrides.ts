// Setting overrides in memory, with the Prisma adapter's semantics: one override per (key, scope),
// a value kept as its JSON round trip, a set of an equal value writing nothing, every set and reset
// a history entry, history newest first. `rows` and `changes` are public for a spec to inspect;
// `beforeHistoryWrite` lets a spec make the history write fail, which leaves the override as it
// was (one transaction, as in Postgres).

import { isDeepStrictEqual } from 'node:util';

import type {
  SettingChange,
  SettingOverride,
  SettingScope,
} from '../../../../platform/core/domain/settings/setting.js';
import type { ISettingOverrides } from '../../../../platform/core/ports/SettingOverrides.port.js';

function slot(key: string, scope: SettingScope): string {
  return `${key}\u0000${scope.level}\u0000${scope.id ?? ''}`;
}

function asJson(value: unknown): unknown {
  if (value === undefined) throw new TypeError('setting_overrides: a value cannot be undefined');
  // A JSON round trip, not a clone: what Postgres keeps of the value.
  const text = JSON.stringify(value);
  return JSON.parse(text) as unknown;
}

// A throw inside becomes a rejection, as an awaited Prisma call's would.
function settle<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

export class FakeSettingOverrides implements ISettingOverrides {
  readonly rows = new Map<string, SettingOverride>();
  // Oldest first, as written.
  readonly changes: SettingChange[] = [];
  beforeHistoryWrite: (() => void) | null = null;

  list(): Promise<readonly SettingOverride[]> {
    return Promise.resolve([...this.rows.values()]);
  }

  set(key: string, scope: SettingScope, value: unknown, by: string): Promise<SettingChange | null> {
    return settle(() => this.setNow(key, scope, value, by));
  }

  reset(key: string, scope: SettingScope, by: string): Promise<SettingChange | null> {
    return settle(() => this.resetNow(key, scope, by));
  }

  private setNow(
    key: string,
    scope: SettingScope,
    value: unknown,
    by: string,
  ): SettingChange | null {
    const after = asJson(value);
    const row = this.rows.get(slot(key, scope));
    if (row !== undefined && isDeepStrictEqual(row.value, after)) return null;
    const changedAt = new Date();
    const change: SettingChange = {
      key,
      scope,
      before: row === undefined ? null : row.value,
      after,
      changedBy: by,
      changedAt,
    };
    this.write(change);
    this.rows.set(slot(key, scope), { key, scope, value: after, changedBy: by, changedAt });
    return change;
  }

  private resetNow(key: string, scope: SettingScope, by: string): SettingChange | null {
    const row = this.rows.get(slot(key, scope));
    if (row === undefined) return null;
    const change: SettingChange = {
      key,
      scope,
      before: row.value,
      after: null,
      changedBy: by,
      changedAt: new Date(),
    };
    this.write(change);
    this.rows.delete(slot(key, scope));
    return change;
  }

  history(keys: readonly string[], limit: number): Promise<readonly SettingChange[]> {
    if (limit <= 0) return Promise.resolve([]);
    return Promise.resolve(
      this.changes
        .filter((change) => keys.includes(change.key))
        .toReversed()
        .slice(0, limit),
    );
  }

  // Before the override changes: a throw here leaves it as it was.
  private write(change: SettingChange): void {
    this.beforeHistoryWrite?.();
    this.changes.push(change);
  }
}
