// How a declared setting's value resolves (_plans/settings-registry/settings-registry.md, 1.2, 1.6a,
// 1.9, 2.5, 2.7): the code default, then its env variable if set and valid, then a database override
// at the most specific scope of the chain that has a valid one. And which stored overrides resolve
// for nothing, so they are reported rather than silently dropped.
//
// Pure: no ports, no env, no I/O. The reader hands in what it read — every override (one coherent
// read), the scope chain (from `chainForScope`, client and change_request dropped) and the env.

import { indexSettings, type SettingsIndex } from './list.js';
import type {
  SettingKind,
  SettingOverride,
  SettingScope,
  SettingSource,
  SettingValueOf,
  TunableSetting,
} from './setting.js';
import { sameScope } from './setting.js';
import { parseEnvValue, parseSettingValue } from './value.js';

export interface ResolveInput {
  // Every stored override; rows of other settings are ignored.
  readonly overrides: readonly SettingOverride[];
  // The scopes to look in, most specific first, ending in global. A scope missing from the chain
  // is never read: the reader builds it from scopes that exist.
  readonly chain: readonly SettingScope[];
  readonly env: Readonly<Record<string, string | undefined>>;
}

// Something a resolution passed over: an env value its setting refuses (the default stands under
// it), or a stored override its setting now refuses (a lowered max, a changed type).
export type ResolutionProblem =
  | {
      readonly layer: 'env';
      readonly variable: string;
      readonly text: string;
      readonly problem: string;
    }
  | { readonly layer: 'override'; readonly override: SettingOverride; readonly problem: string };

export interface Resolved<T> {
  readonly value: T;
  readonly source: SettingSource;
  readonly problems: readonly ResolutionProblem[];
}

export type EnvLayer<T> =
  | { readonly state: 'unset' }
  | { readonly state: 'set'; readonly variable: string; readonly value: T }
  | {
      readonly state: 'invalid';
      readonly variable: string;
      readonly text: string;
      readonly problem: string;
    };

// The env layer of one setting. A variable that is absent or blank is unset; a blank list
// variable (`ROGO_DECIDE_ACT=`) therefore falls to the default, which for a list is the same.
export function envLayer<K extends SettingKind>(
  setting: TunableSetting<K>,
  env: Readonly<Record<string, string | undefined>>,
): EnvLayer<SettingValueOf[K]> {
  if (setting.env === undefined) return { state: 'unset' };
  const text = env[setting.env];
  if (text === undefined || text.trim() === '') return { state: 'unset' };
  const parsed = parseEnvValue(setting, text);
  return parsed.ok
    ? { state: 'set', variable: setting.env, value: parsed.value }
    : { state: 'invalid', variable: setting.env, text, problem: parsed.problem };
}

// The rows stored at exactly `scope` that belong to this setting, in the order they win (1.9): the
// row under its current key, then a row under each former key in `formerly`'s order.
export function overridesAt(
  setting: TunableSetting,
  overrides: readonly SettingOverride[],
  scope: SettingScope,
): SettingOverride[] {
  const keys = [setting.key, ...(setting.formerly ?? [])];
  const out: SettingOverride[] = [];
  for (const key of keys) {
    for (const override of overrides) {
      if (override.key === key && sameScope(override.scope, scope)) out.push(override);
    }
  }
  return out;
}

// The override the page shows as stored at this scope: the first row `overridesAt` finds, valid or
// not, or null.
export function localOverrideOf(
  setting: TunableSetting,
  overrides: readonly SettingOverride[],
  scope: SettingScope,
): SettingOverride | null {
  return overridesAt(setting, overrides, scope)[0] ?? null;
}

// Whether overrides of this setting may be stored at this scope's level at all.
function overridableAt(setting: TunableSetting, scope: SettingScope): boolean {
  return setting.envOnly !== true && setting.scopes.includes(scope.level);
}

export function resolveSetting<K extends SettingKind>(
  setting: TunableSetting<K>,
  input: ResolveInput,
): Resolved<SettingValueOf[K]> {
  const problems: ResolutionProblem[] = [];
  let value: SettingValueOf[K] = setting.default;
  let source: SettingSource = { from: 'default' };

  const env = envLayer(setting, input.env);
  if (env.state === 'set') {
    value = env.value;
    source = { from: 'env', variable: env.variable };
  } else if (env.state === 'invalid') {
    problems.push({ layer: 'env', variable: env.variable, text: env.text, problem: env.problem });
  }

  for (const scope of input.chain) {
    if (!overridableAt(setting, scope)) continue;
    for (const override of overridesAt(setting, input.overrides, scope)) {
      const parsed = parseSettingValue(setting, override.value);
      if (parsed.ok) {
        return {
          value: parsed.value,
          source: { from: 'override', scope: override.scope },
          problems,
        };
      }
      problems.push({ layer: 'override', override, problem: parsed.problem });
    }
  }
  return { value, source, problems };
}

export type UnresolvedReason = 'undeclared' | 'shadowed' | 'scope_gone' | 'invalid';

// Kept structurally equal to `UnresolvedOverride` (core/ports/Settings.port.ts), which the
// domain does not import.
export interface UnresolvedRow {
  readonly override: SettingOverride;
  readonly reason: UnresolvedReason;
}

export interface ClassifyOptions {
  // Whether a customer or repository scope still exists (1.2: its rows stay when it is deleted).
  // The reader answers it from what it read; without it no row is classified `scope_gone`.
  readonly scopeExists?: (scope: SettingScope) => boolean;
}

// Every stored override that resolves for no declaration, and why (2.5, 2.7, 1.9):
//   undeclared  — no declaration carries its key, current or former;
//   scope_gone  — its customer or repository no longer exists;
//   shadowed    — valid, but a row of higher rank at the same scope wins (the current key's row
//                 over a former key's);
//   invalid     — every declaration claiming it refuses it: its value (a lowered max, another
//                 type), its scope level, or any override at all (env-only).
// A row under a split's former key that resolves for at least one claiming declaration is not
// reported.
export function classifyOverrides(
  overrides: readonly SettingOverride[],
  settings: readonly TunableSetting[] | SettingsIndex,
  options: ClassifyOptions = {},
): UnresolvedRow[] {
  const index = isIndex(settings) ? settings : indexSettings(settings);
  const out: UnresolvedRow[] = [];
  for (const override of overrides) {
    const claiming = index.declarationsFor(override.key);
    if (claiming.length === 0) {
      out.push({ override, reason: 'undeclared' });
      continue;
    }
    if (override.scope.level !== 'global' && options.scopeExists?.(override.scope) === false) {
      out.push({ override, reason: 'scope_gone' });
      continue;
    }
    const verdicts = new Set(claiming.map((setting) => verdictFor(setting, override, overrides)));
    if (verdicts.has('counts')) continue;
    out.push({ override, reason: verdicts.has('shadowed') ? 'shadowed' : 'invalid' });
  }
  return out;
}

function verdictFor(
  setting: TunableSetting,
  override: SettingOverride,
  overrides: readonly SettingOverride[],
): 'counts' | 'shadowed' | 'invalid' {
  if (!overridableAt(setting, override.scope)) return 'invalid';
  if (!parseSettingValue(setting, override.value).ok) return 'invalid';
  const winner = overridesAt(setting, overrides, override.scope).find(
    (row) => parseSettingValue(setting, row.value).ok,
  );
  return winner === override ? 'counts' : 'shadowed';
}

function isIndex(settings: readonly TunableSetting[] | SettingsIndex): settings is SettingsIndex {
  return !Array.isArray(settings);
}

// The change-request policy settings' values (1.3), keyed by current key: what a change request
// freezes at start. `resolvedValue` is the reader's resolution at the start's scope, from one read.
export function snapshotValues(
  settings: readonly TunableSetting[],
  resolvedValue: (setting: TunableSetting) => unknown,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const setting of settings) {
    if (setting.effect === 'change_request') out[setting.key] = resolvedValue(setting);
  }
  return Object.freeze(out);
}
