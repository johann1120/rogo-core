// The settings registry (_plans/settings-registry/settings-registry.md, Phase 2): every tunable
// value is declared once, here in code, with its default; an operator overrides it in the database
// without a deploy. A value resolves as the code default, then its env variable if set, then a
// database override at the most specific scope that has one (global → customer → repository).
//
// One file per level-2 functional area declares that functional area's settings (decision 8);
// `index.ts` collects them and refuses a bad list at import, like `profile-catalog.ts`.
//
// Pure: no ports, no env, no I/O. The env layer is handed in by the reader.

// Where an override may be stored. `client` and `change_request` are out (1.2): no candidate varies
// per client, and the change-request value is the freeze (1.3).
export const SETTING_SCOPE_LEVELS = ['global', 'customer', 'repository'] as const;
export type SettingScopeLevel = (typeof SETTING_SCOPE_LEVELS)[number];

// `id` is null exactly for global, as `activity_agents` stores it.
export type SettingScope =
  | { readonly level: 'global'; readonly id: null }
  | { readonly level: 'customer' | 'repository'; readonly id: string };

export const GLOBAL_SCOPE: SettingScope = { level: 'global', id: null };

// When a change takes effect (1.7):
//   live           — read through the cache on every use;
//   change_request — frozen when a change request starts, read from its stored values (1.3);
//   restart        — read once at boot; the page says it applies after a restart.
export const SETTING_EFFECTS = ['live', 'change_request', 'restart'] as const;
export type SettingEffect = (typeof SETTING_EFFECTS)[number];

export const SETTING_KINDS = [
  'integer',
  'number',
  'boolean',
  'string',
  'enum',
  'string_list',
] as const;
export type SettingKind = (typeof SETTING_KINDS)[number];

// The value a kind holds. `string` may be optional (a declared default of null = unset).
export interface SettingValueOf {
  integer: number;
  number: number;
  boolean: boolean;
  string: string | null;
  enum: string;
  string_list: readonly string[];
}

// One declared setting. Named so it does not collide with `SettingDeclaration`
// (`@rogo/api-schemas` provider.ts), the model-settings declaration.
export interface TunableSetting<K extends SettingKind = SettingKind> {
  // `<level-2 functional area id>.<the code's own name for it>` (1.1).
  readonly key: string;
  // The level-2 functional area that owns it: the key's prefix (1.1d).
  readonly owner: string;
  readonly kind: K;
  readonly description: string;
  readonly default: SettingValueOf[K];
  // integer / number: inclusive bounds. string / string_list entries: max length (storage-bound
  // columns, 2.1). string_list: `maxItems`.
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly maxItems?: number;
  // enum: its values (required). string_list: the entries it may hold (optional; an entry outside
  // them is refused, so a typo is a 400, not a silent no-op).
  readonly options?: readonly string[];
  // The levels an override may be stored at. A page-only setting allows none.
  readonly scopes: readonly SettingScopeLevel[];
  readonly effect: SettingEffect;
  // The env variable that is the layer under a database override (decision 7), if any.
  readonly env?: string;
  // Declared for the page only (1.6): the value is read from env alone, before the database is
  // reachable or where an override must not reach (a privacy gate). Every override is refused.
  readonly envOnly?: boolean;
  // Keys this setting was declared under before a rename (1.9). An override stored under one
  // resolves as this setting's.
  readonly formerly?: readonly string[];
  // A capped list's stored-data ceiling (decision 5): every schema that reads stored data keeps a
  // fixed ceiling at least this high. Equals `max` where the declaration carries one.
  readonly storedCeiling?: number;
  // Written only by its feature's own service (6.1): the settings service validates a save or
  // reset, then hands it to the writer that feature registered, which writes the override with
  // whatever else it keeps (an action row, an evaluation). Never written directly; with no writer
  // registered, every save is refused.
  readonly ownWriter?: boolean;
}

export type SettingValue = SettingValueOf[SettingKind];

// A typed handle: `defineSetting` returns the declaration with its value type attached, so a reader
// gets a number back for an integer setting without a cast.
export type Setting<K extends SettingKind = SettingKind> = TunableSetting<K> & {
  readonly __value?: SettingValueOf[K];
};

export type ValueOf<S> = S extends Setting<infer K> ? SettingValueOf[K] : never;

export function defineSetting<K extends SettingKind>(declaration: TunableSetting<K>): Setting<K> {
  return Object.freeze({ ...declaration });
}

// An override as stored: the key it was saved under (a former key included), where, the value,
// and who saved it when.
export interface SettingOverride {
  readonly key: string;
  readonly scope: SettingScope;
  readonly value: unknown;
  readonly changedBy: string;
  readonly changedAt: Date;
}

// One set or reset, as the history keeps it: before and after at that scope (null = no override).
export interface SettingChange {
  readonly key: string;
  readonly scope: SettingScope;
  readonly before: unknown;
  readonly after: unknown;
  readonly changedBy: string;
  readonly changedAt: Date;
}

// Where an effective value came from.
export type SettingSource =
  | { readonly from: 'default' }
  | { readonly from: 'env'; readonly variable: string }
  | { readonly from: 'override'; readonly scope: SettingScope };

export function sameScope(a: SettingScope, b: SettingScope): boolean {
  return a.level === b.level && a.id === b.id;
}
