// The rules a list of declared settings must keep, and the lookups over it
// (_plans/settings-registry/settings-registry.md, 2.1, 1.9). `index.ts` runs the check on the
// shipped list at import, so a bad declaration fails every process that loads it, like
// `profile-catalog.ts`. Takes the list as an argument so a spec can hand it a bad one.
//
// Pure: no ports, no env, no I/O.

import {
  SETTING_EFFECTS,
  SETTING_KINDS,
  SETTING_SCOPE_LEVELS,
  type TunableSetting,
} from './setting.js';
import { parseSettingValue } from './value.js';

const NUMERIC_KINDS: ReadonlySet<string> = new Set(['integer', 'number']);
const TEXT_KINDS: ReadonlySet<string> = new Set(['string', 'string_list']);

// One rule a declaration must keep: null when kept, else what is wrong.
type Rule = (setting: TunableSetting) => string | null;

function identityRule(setting: TunableSetting): string | null {
  if (setting.owner.trim() === '') return 'owner is empty.';
  const named = setting.key.startsWith(`${setting.owner}.`);
  if (!named || setting.key.length <= setting.owner.length + 1) {
    return `the key must be '${setting.owner}.<name>', its owner's id first (1.1).`;
  }
  if (setting.description.trim() === '') return 'description is empty.';
  if (!SETTING_KINDS.includes(setting.kind)) return `unknown kind '${setting.kind}'.`;
  if (!SETTING_EFFECTS.includes(setting.effect)) return `unknown effect '${setting.effect}'.`;
  return null;
}

function scopesRule(setting: TunableSetting): string | null {
  const seen = new Set<string>();
  for (const level of setting.scopes) {
    if (!SETTING_SCOPE_LEVELS.includes(level)) return `unknown scope level '${level}'.`;
    if (seen.has(level)) return `scope level '${level}' is listed twice.`;
    seen.add(level);
  }
  return null;
}

// `options`: an enum's values, required; a string_list's allowed entries, optional (each entry is
// checked against them). Never empty, never one listed twice.
function optionsRule(setting: TunableSetting): string | null {
  if (setting.kind !== 'enum' && setting.kind !== 'string_list') {
    return setting.options === undefined
      ? null
      : 'only an enum or string_list setting has options.';
  }
  if (setting.kind === 'enum' && (setting.options === undefined || setting.options.length === 0)) {
    return 'an enum setting needs options.';
  }
  if (setting.options === undefined) return null;
  if (setting.options.length === 0) return "a string_list setting's options cannot be empty.";
  return new Set(setting.options).size === setting.options.length
    ? null
    : 'an option is listed twice.';
}

function boundsRule(setting: TunableSetting): string | null {
  const { min, max } = setting;
  if ((min !== undefined || max !== undefined) && !NUMERIC_KINDS.has(setting.kind)) {
    return 'only an integer or number setting has min/max.';
  }
  if (min !== undefined && max !== undefined && min > max) {
    return `min ${String(min)} is above max ${String(max)}.`;
  }
  if (setting.maxLength !== undefined && !TEXT_KINDS.has(setting.kind)) {
    return 'only a string or string_list setting has maxLength.';
  }
  if (setting.maxItems !== undefined && setting.kind !== 'string_list') {
    return 'only a string_list setting has maxItems.';
  }
  return null;
}

function storedCeilingRule(setting: TunableSetting): string | null {
  const { storedCeiling, max } = setting;
  if (storedCeiling === undefined || max === undefined || storedCeiling >= max) return null;
  return (
    `storedCeiling ${String(storedCeiling)} is below max ${String(max)}; ` +
    'a stored-data reader would refuse a value the setting allows (decision 5).'
  );
}

function envOnlyRule(setting: TunableSetting): string | null {
  if (setting.envOnly !== true) return null;
  if (setting.scopes.length > 0) {
    return 'an env-only setting allows no override, so it lists no scopes (1.6).';
  }
  if (setting.env === undefined) return 'an env-only setting names its env variable.';
  if (setting.effect === 'change_request') {
    return 'an env-only setting cannot be change-request policy; nothing could freeze it.';
  }
  return null;
}

// A setting its feature writes is read live by that feature: a change-request value is frozen
// from the overrides at start, so its writer's other effects would act on a value no running
// change request reads.
function ownWriterRule(setting: TunableSetting): string | null {
  if (setting.ownWriter !== true) return null;
  if (setting.effect === 'change_request') {
    return 'a setting its own feature writes cannot be change-request policy (6.1).';
  }
  if (setting.envOnly === true) return 'an env-only setting takes no override, so no writer.';
  return null;
}

function defaultRule(setting: TunableSetting): string | null {
  const parsed = parseSettingValue(setting, setting.default);
  return parsed.ok ? null : `its own type refuses its default: ${parsed.problem}.`;
}

function formerlyRule(setting: TunableSetting): string | null {
  return setting.formerly?.includes(setting.key) === true
    ? 'lists its own key as a former key.'
    : null;
}

const RULES: readonly Rule[] = [
  identityRule,
  scopesRule,
  optionsRule,
  boundsRule,
  storedCeilingRule,
  envOnlyRule,
  ownWriterRule,
  defaultRule,
  formerlyRule,
];

function assertOne(setting: TunableSetting): void {
  for (const rule of RULES) {
    const problem = rule(setting);
    if (problem !== null) throw new Error(`setting '${setting.key}': ${problem}`);
  }
}

// Throws on the first broken rule: a duplicate key; a key not starting with `<owner>.`; a default
// its own type or bounds refuse; a former key that is also a declared key; options on a non-enum or
// none on an enum; a stored ceiling below `max`; an env-only setting with scopes, without an env
// variable or with change-request effect; a setting its own feature writes (`ownWriter`) with
// change-request effect or env-only.
export function assertSettingsConsistent(list: readonly TunableSetting[]): void {
  const keys = new Set<string>();
  for (const setting of list) {
    if (keys.has(setting.key)) throw new Error(`setting '${setting.key}' is declared twice.`);
    keys.add(setting.key);
    assertOne(setting);
  }
  for (const setting of list) {
    for (const former of setting.formerly ?? []) {
      if (keys.has(former)) {
        throw new Error(
          `setting '${setting.key}': former key '${former}' is also a declared key; an override ` +
            'stored under it could not tell which setting it is (1.9).',
        );
      }
    }
  }
}

export interface SettingsIndex {
  readonly list: readonly TunableSetting[];
  // The declaration whose current key this is.
  byKey(key: string): TunableSetting | undefined;
  // Every declaration an override stored under `storedKey` belongs to: the one declared under it,
  // or each one listing it in `formerly` (several for a split, 1.9). Empty: undeclared (2.7).
  declarationsFor(storedKey: string): readonly TunableSetting[];
}

export function indexSettings(list: readonly TunableSetting[]): SettingsIndex {
  const byKey = new Map<string, TunableSetting>();
  const byFormer = new Map<string, TunableSetting[]>();
  for (const setting of list) {
    byKey.set(setting.key, setting);
    for (const former of setting.formerly ?? []) {
      const claiming = byFormer.get(former) ?? [];
      claiming.push(setting);
      byFormer.set(former, claiming);
    }
  }
  return {
    list,
    byKey: (key) => byKey.get(key),
    declarationsFor: (storedKey) => {
      const current = byKey.get(storedKey);
      if (current !== undefined) return [current];
      return byFormer.get(storedKey) ?? [];
    },
  };
}
