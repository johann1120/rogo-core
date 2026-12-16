// What an edit to a provider or a model entry changed, as the audit keeps it
// (_plans/llm-provider-design/design.md, D15): one change per field group the
// edit actually moved, each with the value before and after. An edit that sets
// a field to the value it already has moves nothing and records nothing, so
// the history lists only what happened.
//
// Pure. Both adapters (Prisma, the fake) apply an edit through these and write
// the changes as `event_log` rows in the same transaction as the row, so the
// two can never disagree on what an edit recorded.

import { EFFORT_RUNGS, type Effort, type ProviderAccount } from '@rogo/api-schemas';

import type {
  EntryPreset,
  EntrySettings,
  ModelEntryRecord,
  ProviderKind,
  ProviderRecord,
  ProviderSettings,
  Wire,
} from './provider.js';

export type ProviderEventType =
  | 'provider.created'
  | 'provider.url_changed'
  | 'provider.settings_changed'
  | 'provider.account_changed'
  | 'provider.disabled'
  | 'provider.enabled'
  | 'model_entry.created'
  | 'model_entry.label_changed'
  | 'model_entry.family_changed'
  | 'model_entry.window_changed'
  | 'model_entry.levels_changed'
  | 'model_entry.settings_changed'
  | 'model_entry.supported_settings_changed'
  | 'model_entry.preset_changed'
  | 'model_entry.disabled'
  | 'model_entry.enabled';

// A new provider. Id, kind, wire and keyed are fixed from here on (D15).
export interface NewProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly baseURL: string;
  readonly wire: Wire;
  readonly keyed: boolean;
  // Only the fields its kind takes (`kinds.ts`); the caller checks.
  readonly account: ProviderAccount;
  readonly settings: ProviderSettings;
}

// What may change on a provider. A URL is set, never cleared (D2). An account
// replaces the whole object, as settings do.
export interface ProviderPatch {
  baseURL?: string;
  account?: ProviderAccount;
  settings?: ProviderSettings;
  disabled?: boolean;
}

// A new entry. Provider and served name are its key and never change (D15),
// nor does its wire.
export interface NewModelEntry {
  readonly providerId: string;
  readonly servedName: string;
  readonly label: string;
  readonly family: string | null;
  readonly contextWindow: number | null;
  // Stored in rung order (`inRungOrder`); empty: not stated.
  readonly levels: readonly Effort[];
  // Null: the provider's.
  readonly wire: Wire | null;
  // On a kind with presets, the preset its served name is (D8); null otherwise.
  readonly preset: EntryPreset | null;
  readonly settings: EntrySettings;
  // Read from the provider's catalogue by the caller (plan 5b.3).
  readonly supportedSettings: readonly string[] | null;
}

export interface ModelEntryPatch {
  label?: string;
  family?: string | null;
  contextWindow?: number | null;
  levels?: readonly Effort[];
  // The chain and parameters; the slug is the served name's and never moves
  // (D15), so a preset is replaced, never cleared.
  preset?: EntryPreset;
  settings?: EntrySettings;
  // Never typed: what the catalogue said when the entry was last saved.
  supportedSettings?: readonly string[] | null;
  disabled?: boolean;
}

export interface ProviderChange {
  readonly eventType: ProviderEventType;
  readonly providerId: string;
  // The entry changed; null for a change to the provider itself.
  readonly entryId: string | null;
  // The field's value before and after; null before a row existed.
  readonly before: unknown;
  readonly after: unknown;
}

// An edit as the adapters apply it: the fields that move, and what to record.
export interface Edit<P> {
  readonly set: P;
  readonly changes: readonly ProviderChange[];
}

export function providerCreated(row: ProviderRecord): ProviderChange {
  return {
    eventType: 'provider.created',
    providerId: row.id,
    entryId: null,
    before: null,
    after: {
      kind: row.kind,
      baseUrl: row.baseURL,
      wire: row.wire,
      keyed: row.keyed,
      account: row.account,
      settings: row.settings,
    },
  };
}

export function entryCreated(row: ModelEntryRecord): ProviderChange {
  return {
    eventType: 'model_entry.created',
    providerId: row.providerId,
    entryId: row.id,
    before: null,
    after: {
      servedName: row.servedName,
      label: row.label,
      family: row.family,
      contextWindow: row.contextWindow,
      levels: row.levels,
      wire: row.wire,
      preset: row.preset,
      settings: row.settings,
      supportedSettings: row.supportedSettings,
    },
  };
}

// An entry's levels as stored: lowest rung first, each once, so the same
// levels typed in another order are the same levels and record no change.
export function inRungOrder(levels: readonly Effort[]): Effort[] {
  return EFFORT_RUNGS.filter((rung) => levels.includes(rung));
}

export function editProvider(before: ProviderRecord, patch: ProviderPatch): Edit<ProviderPatch> {
  const set: ProviderPatch = {};
  const changes: ProviderChange[] = [];
  const record = (eventType: ProviderEventType, was: unknown, now: unknown): void => {
    changes.push({ eventType, providerId: before.id, entryId: null, before: was, after: now });
  };
  if (patch.baseURL !== undefined && patch.baseURL !== before.baseURL) {
    set.baseURL = patch.baseURL;
    record('provider.url_changed', before.baseURL, patch.baseURL);
  }
  if (patch.account !== undefined && !sameJson(patch.account, before.account)) {
    set.account = patch.account;
    record('provider.account_changed', before.account, patch.account);
  }
  if (patch.settings !== undefined && !sameJson(patch.settings, before.settings)) {
    set.settings = patch.settings;
    record('provider.settings_changed', before.settings, patch.settings);
  }
  if (patch.disabled !== undefined && patch.disabled !== before.disabled) {
    set.disabled = patch.disabled;
    record(
      patch.disabled ? 'provider.disabled' : 'provider.enabled',
      before.disabled,
      patch.disabled,
    );
  }
  return { set, changes };
}

export function editEntry(before: ModelEntryRecord, patch: ModelEntryPatch): Edit<ModelEntryPatch> {
  const set: ModelEntryPatch = {};
  const changes: ProviderChange[] = [];
  const record = (eventType: ProviderEventType, was: unknown, now: unknown): void => {
    changes.push({
      eventType,
      providerId: before.providerId,
      entryId: before.id,
      before: was,
      after: now,
    });
  };
  if (patch.label !== undefined && patch.label !== before.label) {
    set.label = patch.label;
    record('model_entry.label_changed', before.label, patch.label);
  }
  if (patch.family !== undefined && patch.family !== before.family) {
    set.family = patch.family;
    record('model_entry.family_changed', before.family, patch.family);
  }
  if (patch.contextWindow !== undefined && patch.contextWindow !== before.contextWindow) {
    set.contextWindow = patch.contextWindow;
    record('model_entry.window_changed', before.contextWindow, patch.contextWindow);
  }
  const levels = patch.levels === undefined ? undefined : inRungOrder(patch.levels);
  if (movesJson(levels, before.levels)) {
    set.levels = levels;
    record('model_entry.levels_changed', before.levels, levels);
  }
  if (movesJson(patch.preset, before.preset)) {
    set.preset = patch.preset;
    record('model_entry.preset_changed', before.preset, patch.preset);
  }
  if (movesJson(patch.settings, before.settings)) {
    set.settings = patch.settings;
    record('model_entry.settings_changed', before.settings, patch.settings);
  }
  if (movesJson(patch.supportedSettings, before.supportedSettings)) {
    set.supportedSettings = patch.supportedSettings;
    record(
      'model_entry.supported_settings_changed',
      before.supportedSettings,
      patch.supportedSettings,
    );
  }
  if (patch.disabled !== undefined && patch.disabled !== before.disabled) {
    set.disabled = patch.disabled;
    record(
      patch.disabled ? 'model_entry.disabled' : 'model_entry.enabled',
      before.disabled,
      patch.disabled,
    );
  }
  return { set, changes };
}

// The row's `event_data`: which provider (its id is not a uuid, so it cannot
// be the row's `entity_id`), which entry, and the values.
export function changeData(change: ProviderChange): Record<string, unknown> {
  return {
    providerId: change.providerId,
    ...(change.entryId !== null && { entryId: change.entryId }),
    before: change.before,
    after: change.after,
  };
}

// Whether an edit sets a JSON value, and one other than the stored one.
function movesJson<T>(now: T | undefined, was: unknown): now is T {
  return now !== undefined && !sameJson(now, was);
}

// Settings are JSON objects whose key order means nothing: the same settings
// typed in another order are not a change. Array order is kept: it is a
// preset's chain.
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)))
      .map(([key, item]) => [key, canonical(item)]),
  );
}
