// A declared setting's value check (_plans/settings-registry/settings-registry.md, 2.1): what a
// stored override, an env variable or a declared default must be for the setting to accept it.
// Never coerces: a stored "4" is not the integer 4, and a refused value is reported, not repaired.
//
// Pure: no ports, no env, no I/O.

import type { SettingKind, SettingValueOf, TunableSetting } from './setting.js';

export type SettingParse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: string };

function refuse(problem: string): { ok: false; problem: string } {
  return { ok: false, problem };
}

function describeType(raw: unknown): string {
  if (raw === null) return 'null';
  if (Array.isArray(raw)) return 'an array';
  return `a ${typeof raw}`;
}

function checkBounds(setting: TunableSetting, value: number): string | null {
  if (setting.min !== undefined && value < setting.min) {
    return `${String(value)} is below the minimum ${String(setting.min)}`;
  }
  if (setting.max !== undefined && value > setting.max) {
    return `${String(value)} is above the maximum ${String(setting.max)}`;
  }
  return null;
}

function checkLength(setting: TunableSetting, text: string, what: string): string | null {
  if (setting.maxLength !== undefined && text.length > setting.maxLength) {
    return `${what} is ${String(text.length)} characters, over the maximum ${String(setting.maxLength)}`;
  }
  return null;
}

// Whether `raw` is a value this setting accepts: its kind (an integer is a safe integer, a number a
// finite one), its bounds, its enum options, its string length and its list's size.
export function parseSettingValue<K extends SettingKind>(
  setting: TunableSetting<K>,
  raw: unknown,
): SettingParse<SettingValueOf[K]> {
  return PARSERS[setting.kind](setting, raw) as SettingParse<SettingValueOf[K]>;
}

type Parser = (setting: TunableSetting, raw: unknown) => SettingParse<unknown>;

function shown(raw: unknown): string {
  return typeof raw === 'number' ? String(raw) : describeType(raw);
}

function withinBounds(setting: TunableSetting, value: number): SettingParse<unknown> {
  const problem = checkBounds(setting, value);
  return problem === null ? { ok: true, value } : refuse(problem);
}

function parseInteger(setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
    return refuse(`expected an integer, got ${shown(raw)}`);
  }
  return withinBounds(setting, raw);
}

function parseNumber(setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return refuse(`expected a finite number, got ${shown(raw)}`);
  }
  return withinBounds(setting, raw);
}

function parseBoolean(_setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  return typeof raw === 'boolean'
    ? { ok: true, value: raw }
    : refuse(`expected a boolean, got ${describeType(raw)}`);
}

function parseString(setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  // null is the unset value of an optional string: one whose declared default is null.
  if (raw === null && setting.default === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return refuse(`expected a string, got ${describeType(raw)}`);
  const problem = checkLength(setting, raw, 'the value');
  return problem === null ? { ok: true, value: raw } : refuse(problem);
}

function parseEnum(setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  if (typeof raw !== 'string')
    return refuse(`expected one of the options, got ${describeType(raw)}`);
  const options = setting.options ?? [];
  if (options.includes(raw)) return { ok: true, value: raw };
  const listed = options.map((option) => `'${option}'`).join(', ');
  return refuse(`'${raw}' is not one of ${listed}`);
}

function parseStringList(setting: TunableSetting, raw: unknown): SettingParse<unknown> {
  if (!Array.isArray(raw)) return refuse(`expected a list of strings, got ${describeType(raw)}`);
  if (setting.maxItems !== undefined && raw.length > setting.maxItems) {
    return refuse(
      `the list has ${String(raw.length)} entries, over the maximum ${String(setting.maxItems)}`,
    );
  }
  const entries: string[] = [];
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== 'string') {
      return refuse(`entry ${String(i)} is ${describeType(entry)}, not a string`);
    }
    const problem = checkLength(setting, entry, `entry ${String(i)}`);
    if (problem !== null) return refuse(problem);
    if (setting.options !== undefined && !setting.options.includes(entry)) {
      const listed = setting.options.map((option) => `'${option}'`).join(', ');
      return refuse(`entry ${String(i)} '${entry}' is not one of ${listed}`);
    }
    entries.push(entry);
  }
  return { ok: true, value: Object.freeze(entries) };
}

const PARSERS: Readonly<Record<SettingKind, Parser>> = {
  integer: parseInteger,
  number: parseNumber,
  boolean: parseBoolean,
  string: parseString,
  enum: parseEnum,
  string_list: parseStringList,
};

// The env layer (decision 7): the text of a setting's env variable read as its kind, then checked
// like any other value. Parsed as `env.ts` parses the same variables — a number by `Number()` (as
// `z.coerce.number()` does), a list comma-separated with blanks dropped (as `ROGO_DECIDE_ACT`),
// a string trimmed. A boolean is `true`/`1` or `false`/`0`; `env.ts` reads every other text as
// false, this refuses it (the reader then keeps the default, which for every declared env boolean
// is false). Blank text is not handled here: the reader treats a blank variable as unset.
export function parseEnvValue<K extends SettingKind>(
  setting: TunableSetting<K>,
  text: string,
): SettingParse<SettingValueOf[K]> {
  const raw = envTextAsKind(setting.kind, text);
  if (!raw.ok) return raw;
  return parseSettingValue(setting, raw.value);
}

function envTextAsKind(kind: SettingKind, text: string): SettingParse<unknown> {
  switch (kind) {
    case 'integer':
    case 'number': {
      const trimmed = text.trim();
      const value = Number(trimmed);
      return trimmed === '' || Number.isNaN(value)
        ? refuse(`'${text}' is not a number`)
        : { ok: true, value };
    }
    case 'boolean': {
      const trimmed = text.trim();
      if (trimmed === 'true' || trimmed === '1') return { ok: true, value: true };
      if (trimmed === 'false' || trimmed === '0') return { ok: true, value: false };
      return refuse(`'${text}' is not true, 1, false or 0`);
    }
    case 'string':
    case 'enum': {
      // Trimmed, as env.ts trims the variables it reads as text (ROGO_ASK_MODEL).
      return { ok: true, value: text.trim() };
    }
    case 'string_list': {
      return {
        ok: true,
        value: text
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry !== ''),
      };
    }
  }
}
