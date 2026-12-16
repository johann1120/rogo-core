// The Settings page's words and parsing (_plans/settings-registry/settings-registry.md, 4.2): a
// setting's value as text and back, per kind; where an effective value came from; when a change
// takes effect (1.7); and whether this scope may hold an override at all. Pure: no React, no api.

import type {
  SettingDescriptor,
  SettingEffectWire,
  SettingScopeLevelWire,
  SettingScopeWire,
  SettingSourceWire,
  SettingUnresolvedReason,
} from '@rogo/api-schemas';

export const PURPOSE =
  'Every tunable value Rogo declares, with its default: an override saved here, for everything, one customer or one repository, wins over the default and the env variable.';

// A scope the page can show, with the words it is called by.
export interface ScopeChoice {
  readonly scope: SettingScopeWire;
  // "Global", the customer's name, the repository's name.
  readonly name: string;
}

// When a change takes effect, said under every field (1.7, decision 9).
const EFFECT_WORDS = new Map<SettingEffectWire, string>([
  ['live', 'Applies within 30 seconds.'],
  ['change_request', 'Applies to change requests started after you save.'],
  ['restart', 'Applies after a restart.'],
]);

export function effectHint(effect: SettingEffectWire): string {
  return EFFECT_WORDS.get(effect) ?? effect;
}

const LEVEL_WORDS = new Map<SettingScopeLevelWire, string>([
  ['global', 'global'],
  ['customer', 'customer'],
  ['repository', 'repository'],
]);

function levelWords(level: SettingScopeLevelWire): string {
  return LEVEL_WORDS.get(level) ?? level;
}

// A value as the page shows it: a list one item after another, an unset string as such.
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return 'unset';
  if (Array.isArray(value)) return value.length === 0 ? 'none' : value.map(String).join(', ');
  if (typeof value === 'string') return value === '' ? '(empty)' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

// A stored value as the field's text: a list one item per line.
export function fieldTextOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(String).join('\n');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

export type ParsedSetting =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: string };

const INTEGER = /^-?\d+$/;

// The field's text as the value the api takes; the api checks the bounds and options.
export function parseFieldText(setting: SettingDescriptor, text: string): ParsedSetting {
  const trimmed = text.trim();
  switch (setting.kind) {
    case 'integer': {
      if (!INTEGER.test(trimmed)) return { ok: false, problem: 'A whole number.' };
      return { ok: true, value: Number(trimmed) };
    }
    case 'number': {
      const value = trimmed === '' ? Number.NaN : Number(trimmed);
      if (!Number.isFinite(value)) return { ok: false, problem: 'A number.' };
      return { ok: true, value };
    }
    case 'boolean': {
      if (trimmed === 'true') return { ok: true, value: true };
      if (trimmed === 'false') return { ok: true, value: false };
      return { ok: false, problem: 'True or false.' };
    }
    case 'enum': {
      if (trimmed === '') return { ok: false, problem: 'Pick one.' };
      return { ok: true, value: trimmed };
    }
    case 'string': {
      return { ok: true, value: text };
    }
    case 'string_list': {
      return {
        ok: true,
        value: text
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== ''),
      };
    }
  }
}

function bounds(setting: SettingDescriptor): string {
  const { min, max } = setting;
  if (min !== null && max !== null) return `${String(min)} to ${String(max)}`;
  if (min !== null) return `at least ${String(min)}`;
  if (max !== null) return `at most ${String(max)}`;
  return '';
}

// What the field takes, in words.
function takes(setting: SettingDescriptor): string {
  switch (setting.kind) {
    case 'integer': {
      const range = bounds(setting);
      return range === '' ? 'A whole number.' : `A whole number, ${range}.`;
    }
    case 'number': {
      const range = bounds(setting);
      return range === '' ? 'A number.' : `A number, ${range}.`;
    }
    case 'boolean': {
      return 'True or false.';
    }
    case 'enum': {
      return `One of ${(setting.options ?? []).join(', ')}.`;
    }
    case 'string': {
      return setting.maxLength === null
        ? 'Text.'
        : `Text, at most ${String(setting.maxLength)} characters.`;
    }
    case 'string_list': {
      const items = setting.maxItems === null ? '' : `, at most ${String(setting.maxItems)}`;
      // A list that takes only some values says which (`harnesses.claudeCode.apiKeyFor`).
      const options = setting.options ?? [];
      const from = options.length === 0 ? '' : `, from: ${options.join(', ')}`;
      return `One per line${items}${from}.`;
    }
  }
}

// The default, and what the field takes.
export function defaultHint(setting: SettingDescriptor): string {
  return `Default: ${valueText(setting.default)}. ${takes(setting)}`;
}

// Where the value in force here came from, as seen from the scope the page shows.
export function sourceWords(
  source: SettingSourceWire,
  here: SettingScopeWire,
  names: ReadonlyMap<string, string>,
): string {
  switch (source.from) {
    case 'default': {
      return 'the default';
    }
    case 'env': {
      return `env ${source.variable}`;
    }
    case 'override': {
      const at = source.scope;
      if (at.level === 'global') return 'global';
      if (at.level === here.level && at.id === here.id) return `this ${levelWords(at.level)}`;
      const name = names.get(at.id);
      return name === undefined
        ? `the ${levelWords(at.level)}`
        : `the ${levelWords(at.level)} ${name}`;
    }
  }
}

export function effectiveHint(
  effective: unknown,
  source: SettingSourceWire,
  here: SettingScopeWire,
  names: ReadonlyMap<string, string>,
): string {
  return `In force here: ${valueText(effective)}, from ${sourceWords(source, here, names)}.`;
}

// Why the field cannot be edited at this scope, or null when it can: a page-only setting is read
// from its env variable alone (1.6); another is stored only at the levels it declares (1.2).
export function readOnlyReason(setting: SettingDescriptor, here: SettingScopeWire): string | null {
  if (setting.envOnly) {
    return setting.env === null
      ? 'Set by the environment; not editable here.'
      : `Set by the env variable ${setting.env}; not editable here.`;
  }
  if (!setting.scopes.includes(here.level)) {
    if (setting.scopes.length === 0) return 'Not editable here.';
    return `Set at ${setting.scopes.map((level) => levelWords(level)).join(' or ')}; not at this ${levelWords(here.level)}.`;
  }
  return null;
}

// A scope as a history line names it.
export function scopeWords(scope: SettingScopeWire, names: ReadonlyMap<string, string>): string {
  if (scope.level === 'global') return 'global';
  const name = names.get(scope.id);
  return name === undefined ? levelWords(scope.level) : `${levelWords(scope.level)} ${name}`;
}

// A before or after in the history: null is "no override".
export function changeText(value: unknown): string {
  return value === null || value === undefined ? 'no override' : valueText(value);
}

const REASON_WORDS = new Map<SettingUnresolvedReason, string>([
  ['undeclared', 'no setting declares this key'],
  ['shadowed', 'an override under its newer key at the same scope wins'],
  ['scope_gone', 'its customer or repository is gone'],
  ['invalid', 'its value is not one the setting accepts now'],
]);

export function unresolvedReasonWords(reason: SettingUnresolvedReason): string {
  return REASON_WORDS.get(reason) ?? reason;
}

// A key and scope as one element id (`<Label htmlFor>`): unique on the page, safe in a selector.
export function settingFieldId(key: string, scope: SettingScopeWire): string {
  return `setting-${scope.level}-${scope.id ?? 'all'}-${key}`.replaceAll(/[^A-Za-z0-9_-]/g, '-');
}

// A minus sign is on no phone's number pad, so a field that takes one is typed as text.
export function inputModeOf(setting: SettingDescriptor): 'numeric' | 'decimal' | 'text' {
  if (setting.min === null || setting.min < 0) return 'text';
  return setting.kind === 'integer' ? 'numeric' : 'decimal';
}
