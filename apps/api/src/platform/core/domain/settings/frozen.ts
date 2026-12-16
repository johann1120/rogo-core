// A change request's frozen settings (_plans/settings-registry/settings-registry.md, 1.3 and
// Phase 3): the values of its change-request policy settings, taken once when it starts and kept
// for its whole life — redo and resume reuse them. Keyed by the key each setting had at capture
// (`snapshotValues` in resolve.ts); a snapshot is never rewritten after a rename (1.9).
//
// Pure: no ports, no env, no I/O. The snapshot is read through the IFrozenSettings port.

import type { Setting, SettingKind, SettingValueOf } from './setting.js';
import { parseSettingValue } from './value.js';

// As stored on the change-request row: setting key → value. Opaque until a declaration reads it.
export type FrozenSettings = Readonly<Record<string, unknown>>;

// What the snapshot holds for this setting: under its current key first, then under each key it
// was declared under before (1.9 — a snapshot taken before a rename keeps the old key). Undefined
// when it holds none of them.
function storedValueOf(frozen: FrozenSettings, setting: Setting): unknown {
  const stored = new Map(Object.entries(frozen));
  for (const key of [setting.key, ...(setting.formerly ?? [])]) {
    const value = stored.get(key);
    if (value !== undefined) return value;
  }
  return undefined;
}

// The value a change request runs this setting with. The code default when there is no snapshot
// (a change request started before the freeze existed reads the code defaults, never today's
// overrides — 1.3), when the snapshot does not hold the setting (it was declared after the start),
// or when the stored value is not one the declaration accepts now (a changed type or bounds): a
// stored value is checked, never coerced. The first key present decides — a current key's value
// wins over a former key's.
export function frozenValue<K extends SettingKind>(
  frozen: FrozenSettings | null,
  setting: Setting<K>,
): SettingValueOf[K] {
  if (frozen === null) return setting.default;
  const stored = storedValueOf(frozen, setting);
  if (stored === undefined) return setting.default;
  const parsed = parseSettingValue(setting, stored);
  return parsed.ok ? parsed.value : setting.default;
}

/**
 * The value a change request runs this setting with, where one that froze no value for it — no
 * snapshot, or one taken before the setting was declared — keeps `before`: the behaviour it
 * started with, not the default a new change request gets. A held value reads as `frozenValue`.
 */
export function frozenValueOrBefore<K extends SettingKind>(
  frozen: FrozenSettings | null,
  setting: Setting<K>,
  before: SettingValueOf[K],
): SettingValueOf[K] {
  if (frozen === null || storedValueOf(frozen, setting) === undefined) return before;
  return frozenValue(frozen, setting);
}
