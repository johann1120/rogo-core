// The settings registry's store (_plans/settings-registry/settings-registry.md, 2.3): the database
// overrides of declared settings, one row per (key, scope level, scope id), and the history of
// every set and reset. It stores what it is given — what may be stored (a declared key, its type,
// an allowed scope, a value in range) is decided by the settings service before it gets here.

import type { SettingChange, SettingOverride, SettingScope } from '../domain/settings/setting.js';

export interface ISettingOverrides {
  // Every stored override, as one coherent read (one query, never rows from different moments).
  // Cached by the Prisma adapter for 30 s and dropped on its own write; another process sees a
  // change within the TTL.
  list(options?: { fresh?: boolean }): Promise<readonly SettingOverride[]>;
  // Stores `value` at the scope, and its history row, in one transaction. Returns the change, or
  // null when the stored value is already equal (nothing written, no history).
  set(key: string, scope: SettingScope, value: unknown, by: string): Promise<SettingChange | null>;
  // Removes the override at the scope, and writes its history row, in one transaction. Null when
  // there was none.
  reset(key: string, scope: SettingScope, by: string): Promise<SettingChange | null>;
  // The changes of these keys (a setting's key and its former keys), newest first.
  history(keys: readonly string[], limit: number): Promise<readonly SettingChange[]>;
}

let _impl: ISettingOverrides | undefined;

export function registerSettingOverrides(impl: ISettingOverrides): void {
  _impl = impl;
}

export function getSettingOverrides(): ISettingOverrides {
  if (!_impl) {
    throw new Error('ISettingOverrides not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSettingOverrides(): void {
  _impl = undefined;
}
