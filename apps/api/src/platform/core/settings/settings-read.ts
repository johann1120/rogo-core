// A setting found and read (model-step-tools 10.2): what `settings_read` answers in Ask, step-in and
// the ask judge — "where do we set how many rounds", "what is the lint timeout" — from the settings
// registry, in place of a model's grep through Rogo's source for a constant a setting may override.
//
// A setting is named by its key, or found by words: each word in its key or description. Each one
// found comes with what it is, its value in force at the scope asked (a repository's, which takes
// its customer's and the global ones under it; else the global one) and where that value comes
// from, the value a change request froze at its start where the setting is frozen, and where it is
// changed. Reads only.

import { describeSetting } from '../domain/settings/descriptor.js';
import { frozenValue } from '../domain/settings/frozen.js';
import { SETTINGS, settingByKey } from '../domain/settings/index.js';
import {
  GLOBAL_SCOPE,
  type Setting,
  type SettingScope,
  type SettingSource,
  type TunableSetting,
} from '../domain/settings/setting.js';
import type { IFrozenSettings } from '../ports/FrozenSettings.port.js';
import type { ISettings } from '../ports/Settings.port.js';

const SETTINGS_READ_LIMIT = 10;
// Where a person changes a setting.
const SETTINGS_PAGE = '/settings';

export interface SettingsReadDeps {
  readonly settings: Pick<ISettings, 'describe'>;
  readonly frozen?: Pick<IFrozenSettings, 'read'>;
}

export interface SettingsReadQuery {
  readonly key?: string | undefined;
  readonly query?: string | undefined;
  readonly repositoryId?: string | undefined;
  readonly changeRequestId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SettingRead {
  readonly key: string;
  readonly description: string;
  readonly kind: string;
  readonly default: unknown;
  readonly bounds: { min: number | null; max: number | null; options: string[] | null };
  // The value in force at the scope read, and where it comes from.
  readonly effective: unknown;
  readonly source: string;
  // When a change request was named and the setting is frozen at its start: the value it runs with.
  readonly frozen?: unknown;
  // How a change takes effect, and at which levels it may be overridden.
  readonly effect: string;
  readonly changeAt: readonly string[];
  readonly where: string;
}

export interface SettingsReadAnswer {
  readonly scope: string;
  readonly settings: readonly SettingRead[];
  // Matched past `limit`, not listed.
  readonly more: number;
  readonly says: string;
}

function sourceWords(source: SettingSource): string {
  if (source.from === 'default') return 'the code default';
  if (source.from === 'env') return `the env variable ${source.variable}`;
  return `an override at ${scopeWords(source.scope)}`;
}

function scopeWords(scope: SettingScope): string {
  return scope.level === 'global' ? 'global' : `${scope.level} ${scope.id}`;
}

function whereWords(setting: TunableSetting): string {
  if (setting.envOnly === true)
    return `env only: set ${setting.env ?? 'its env variable'} on the box; the Settings page shows it.`;
  if (setting.scopes.length === 0) return 'not overridable; the Settings page shows it.';
  const notes = [
    `the Settings page (${SETTINGS_PAGE}), at ${setting.scopes.join(', ')}`,
    ...(setting.effect === 'change_request'
      ? ['a running change request keeps the value it froze']
      : []),
    ...(setting.effect === 'restart' ? ['takes effect after a restart'] : []),
  ];
  return `${notes.join('; ')}.`;
}

// Each word of the query in the setting's key or description, case aside.
function matches(setting: TunableSetting, words: readonly string[]): boolean {
  const text = `${setting.key} ${setting.description} ${(setting.formerly ?? []).join(' ')}`
    .toLowerCase()
    .replaceAll(/[._-]/g, ' ');
  return words.every((word) => text.includes(word) || text.replaceAll(' ', '').includes(word));
}

function wordsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[\s,]+/)
    .map((word) => word.replaceAll(/[._-]/g, ''))
    .filter((word) => word.length > 1);
}

function found(query: SettingsReadQuery): TunableSetting[] {
  if (query.key !== undefined) {
    const one = settingByKey(query.key);
    return one === undefined ? [] : [one];
  }
  const words = wordsOf(query.query ?? '');
  return words.length === 0 ? [] : SETTINGS.filter((setting) => matches(setting, words));
}

/** The settings a key or words name, each with its value in force at the scope and where it is set. */
export async function settingsRead(
  deps: SettingsReadDeps,
  query: SettingsReadQuery,
): Promise<SettingsReadAnswer> {
  const scope: SettingScope =
    query.repositoryId === undefined
      ? GLOBAL_SCOPE
      : { level: 'repository', id: query.repositoryId };
  const limit = query.limit ?? SETTINGS_READ_LIMIT;
  const all = found(query);
  const shown = all.slice(0, limit);
  if (shown.length === 0)
    return {
      scope: scopeWords(scope),
      settings: [],
      more: 0,
      says:
        query.key === undefined
          ? `No setting matches "${query.query ?? ''}"; try fewer or other words.`
          : `No setting is declared as ${query.key}; find it with \`query\`.`,
    };
  const atScope = await deps.settings.describe(scope);
  const views = new Map(atScope.map((view) => [view.setting.key, view]));
  const frozen =
    query.changeRequestId === undefined || deps.frozen === undefined
      ? null
      : await deps.frozen.read(query.changeRequestId);
  const settings = shown.map((setting): SettingRead => {
    const described = describeSetting(setting);
    const view = views.get(setting.key);
    return {
      key: setting.key,
      description: setting.description,
      kind: setting.kind,
      default: described.default,
      bounds: { min: described.min, max: described.max, options: described.options },
      effective: view?.effective ?? described.default,
      source: view === undefined ? 'the code default' : sourceWords(view.source),
      ...(query.changeRequestId !== undefined &&
        setting.effect === 'change_request' && {
          frozen: frozenValue(frozen, setting as Setting),
        }),
      effect: setting.effect,
      changeAt: [...setting.scopes],
      where: whereWords(setting),
    };
  });
  return {
    scope: scopeWords(scope),
    settings,
    more: all.length - shown.length,
    says: `${String(all.length)} setting${all.length === 1 ? '' : 's'} found; values at ${scopeWords(scope)}.`,
  };
}
