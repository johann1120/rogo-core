// The settings registry's reader (_plans/settings-registry/settings-registry.md, 2.2): the effective
// value of a declared setting — the code default, then its env variable if set, then a database
// override at the most specific scope that has one (global → customer → repository).
//
// Change-request policy settings are never read here by a running change request: it reads the
// values frozen at its start (Phase 3). Restart-required ones are read once at boot.

import type { FrozenSettings } from '../domain/settings/frozen.js';
import type {
  Setting,
  SettingChange,
  SettingKind,
  SettingOverride,
  SettingScope,
  SettingSource,
  SettingValueOf,
  TunableSetting,
} from '../domain/settings/setting.js';

// One setting as the page shows it at a scope.
export interface SettingView {
  readonly setting: TunableSetting;
  // The override stored at exactly this scope, if any.
  readonly local: SettingOverride | null;
  // What is in force at this scope, and where it came from.
  readonly effective: unknown;
  readonly source: SettingSource;
}

// An override nothing declares (2.7), or one a newer key's override at the same scope shadows
// (1.9), or one whose scope no longer exists (1.2).
export interface UnresolvedOverride {
  readonly override: SettingOverride;
  readonly reason: 'undeclared' | 'shadowed' | 'scope_gone' | 'invalid';
}

// Every change-request policy setting's value at a scope, from one read (1.3).
// The same type a change request's frozen values are stored as (`core/domain/settings/frozen.ts`).
export type SettingsSnapshot = FrozenSettings;

export interface ISettings {
  get<K extends SettingKind>(setting: Setting<K>, at?: SettingScope): Promise<SettingValueOf[K]>;
  // The change-request policy settings at a scope, for the freeze at start.
  snapshot(at: SettingScope): Promise<SettingsSnapshot>;
  // The page (Phase 4).
  describe(at: SettingScope): Promise<readonly SettingView[]>;
  // Refuses (`SettingRefusal`, core/settings/errors.ts, with its `code` and `field`) an unknown
  // or former key, a wrong type, an unsupported scope, a scope that does not exist, an
  // out-of-range value and a page-only setting. `get`, `snapshot` and `describe` refuse a scope
  // that does not exist the same way. Implemented by `SettingsService` (core/settings/).
  set(key: string, at: SettingScope, value: unknown, by: string): Promise<SettingChange | null>;
  reset(key: string, at: SettingScope, by: string): Promise<SettingChange | null>;
  history(key: string, limit: number): Promise<readonly SettingChange[]>;
  unresolved(): Promise<readonly UnresolvedOverride[]>;
}

let _impl: ISettings | undefined;

export function registerSettings(impl: ISettings): void {
  _impl = impl;
}

export function getSettings(): ISettings {
  if (!_impl) {
    throw new Error('ISettings not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSettings(): void {
  _impl = undefined;
}
