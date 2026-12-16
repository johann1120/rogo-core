// A model entry's request settings, and a provider's or an entry's headers, as the forms edit
// them (`_docs/model-settings.md`; llm-provider-design implementation plan 5b.8). A kind declares
// every setting it takes per request format, typed and ranged (`GET /api/providers/kinds`); a
// model narrows that where its provider lists what it takes; the entry dialog offers one typed
// field per setting taken, and a blank field sends nothing. A setting stored before its model
// stopped taking it is kept as stored, never edited, until it is removed. Headers are transport:
// a name and a value per row. What the api refuses is refused here first, in its words, under
// the field it was typed in.

import {
  type EntrySettings,
  entrySettingsSchema,
  type ProviderKindInfo,
  providerSettingsSchema,
  type SettingDeclaration,
  type SettingValue,
  type Wire,
} from '@rogo/api-schemas';

// ── What a model takes ──────────────────────────────────────────────────────

/** The settings a kind declares on a request format; none on a format it declares none for. */
export function declaredSettings(
  kind: ProviderKindInfo | undefined,
  wire: Wire,
): readonly SettingDeclaration[] {
  return kind?.formats.find((format) => format.wire === wire)?.settings ?? [];
}

/**
 * What a model takes of them: a gateway field always (no catalogue lists one), the rest when its
 * provider lists them for the model — every one when it lists none (`null`).
 */
export function takenSettings(
  declared: readonly SettingDeclaration[],
  supported: readonly string[] | null,
): SettingDeclaration[] {
  return declared.filter(
    (setting) => setting.gateway || supported === null || supported.includes(setting.key),
  );
}

/**
 * A preset chain's list: one parameter set goes to whichever model answers, so it is what every
 * model whose list is known takes. A model whose list is unknown narrows nothing; null when none
 * is known.
 */
export function chainSupported(lists: readonly (readonly string[] | null)[]): string[] | null {
  const known = lists.filter((list): list is readonly string[] => list !== null);
  const [first, ...rest] = known;
  if (first === undefined) return null;
  return first.filter((key) => rest.every((list) => list.includes(key)));
}

function numberHint({ type, min, max }: SettingDeclaration): string {
  const what = type === 'integer' ? 'A whole number' : 'A number';
  if (min !== null && max !== null) return `${what} from ${String(min)} to ${String(max)}.`;
  if (min !== null) return `${what}, at least ${String(min)}.`;
  if (max !== null) return `${what}, at most ${String(max)}.`;
  return `${what}.`;
}

/** A setting's type and range in words, for the line under its field. */
export function settingHint(declared: SettingDeclaration): string {
  switch (declared.type) {
    case 'number':
    case 'integer': {
      return numberHint(declared);
    }
    case 'boolean': {
      return 'True or false.';
    }
    case 'string_list': {
      return String.raw`One per line; \n for a newline.`;
    }
    case 'object': {
      return declared.gateway
        ? 'A JSON object. The provider’s own field: every model takes it.'
        : 'A JSON object.';
    }
  }
}

// ── One setting's field ─────────────────────────────────────────────────────

// A list item on its line: a backslash, a newline, a return and a tab written as escapes, so
// every item is one line and reads back as it was.
const ESCAPED = new Map([
  ['\\', String.raw`\\`],
  ['\n', String.raw`\n`],
  ['\r', String.raw`\r`],
  ['\t', String.raw`\t`],
]);
const UNESCAPED = new Map([...ESCAPED].map(([raw, escaped]) => [escaped, raw]));

function escapeItem(item: string): string {
  return item.replaceAll(/[\\\n\r\t]/g, (raw) => ESCAPED.get(raw) ?? raw);
}

function unescapeItem(line: string): string {
  return line.replaceAll(/\\[\\nrt]/g, (escaped) => UNESCAPED.get(escaped) ?? escaped);
}

/** A stored value as its field shows it. */
export function settingTextOf(value: SettingValue): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => escapeItem(item)).join('\n');
  return JSON.stringify(value, null, 2);
}

export type SettingRead =
  | { readonly ok: true; readonly value: SettingValue | undefined }
  | { readonly ok: false; readonly problem: string };

// The api's words for a value out of type or range (`core/domain/providers/settings.ts`).
function readNumber(declared: SettingDeclaration, text: string): SettingRead {
  const { key, type, min, max } = declared;
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false, problem: `'${key}' is a number.` };
  if (type === 'integer' && !Number.isInteger(value)) {
    return { ok: false, problem: `'${key}' is a whole number.` };
  }
  if (min !== null && value < min) {
    return { ok: false, problem: `'${key}' is at least ${String(min)}.` };
  }
  if (max !== null && value > max) {
    return { ok: false, problem: `'${key}' is at most ${String(max)}.` };
  }
  return { ok: true, value };
}

// One item per line; a blank line is none.
function readList(text: string): SettingRead {
  const items = text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '')
    .map((line) => unescapeItem(line));
  return { ok: true, value: items.length === 0 ? undefined : items };
}

// An empty object routes nothing, so it is not sent.
function readObject(declared: SettingDeclaration, text: string): SettingRead {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: `Not JSON. '${declared.key}' is an object, e.g. { "key": 1 }.` };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problem: `'${declared.key}' is an object.` };
  }
  return {
    ok: true,
    value: Object.keys(value).length === 0 ? undefined : (value as Record<string, unknown>),
  };
}

/** What one field says: a value, nothing (blank), or what is wrong with it. */
export function readSetting(declared: SettingDeclaration, text: string): SettingRead {
  if (text.trim() === '') return { ok: true, value: undefined };
  switch (declared.type) {
    case 'number':
    case 'integer': {
      return readNumber(declared, text.trim());
    }
    case 'boolean': {
      return text === 'true' || text === 'false'
        ? { ok: true, value: text === 'true' }
        : { ok: false, problem: `'${declared.key}' is true or false.` };
    }
    case 'string_list': {
      return readList(text);
    }
    case 'object': {
      return readObject(declared, text.trim());
    }
  }
}

// ── Headers ─────────────────────────────────────────────────────────────────

/** One header as its row edits it; `id` keys the row while the form is open. */
export interface HeaderRow {
  readonly id: number;
  readonly name: string;
  readonly value: string;
}

export function headerRowsOf(headers?: Readonly<Record<string, string>>): HeaderRow[] {
  return Object.entries(headers ?? {}).map(([name, value], id) => ({ id, name, value }));
}

/** The rows with a blank one added at the end. */
export function withHeaderRow(rows: readonly HeaderRow[]): HeaderRow[] {
  const id = rows.reduce((last, row) => Math.max(last, row.id), -1) + 1;
  return [...rows, { id, name: '', value: '' }];
}

export type HeadersRead =
  | { readonly ok: true; readonly headers: Record<string, string> }
  | { readonly ok: false; readonly problem: string };

/**
 * The headers the rows say; a row left blank is none. A row with half of it typed, a name twice
 * (in any case) and the credential's header are refused — the last in the api's own words.
 */
export function readHeaders(rows: readonly HeaderRow[]): HeadersRead {
  const pairs: [string, string][] = [];
  for (const row of rows) {
    const name = row.name.trim();
    const value = row.value.trim();
    if (name === '' && value === '') continue;
    if (name === '') return { ok: false, problem: 'Name each header, or remove its row.' };
    if (value === '') return { ok: false, problem: `Give '${name}' a value, or remove its row.` };
    if (pairs.some(([other]) => other.toLowerCase() === name.toLowerCase())) {
      return { ok: false, problem: `'${name}' is listed twice.` };
    }
    pairs.push([name, value]);
  }
  const headers = Object.fromEntries(pairs);
  const parsed = providerSettingsSchema.safeParse({ headers });
  if (parsed.success) return { ok: true, headers };
  return { ok: false, problem: parsed.error.issues[0]?.message ?? 'Check the headers.' };
}

// ── An entry's settings ─────────────────────────────────────────────────────

/** An entry's settings as the dialog holds them. */
export interface SettingsDraft {
  /** What each setting's field holds, by key; blank sends nothing. */
  readonly body: ReadonlyMap<string, string>;
  /** Stored settings the model no longer takes: kept as stored, never edited, until removed. */
  readonly kept: ReadonlyMap<string, SettingValue>;
  readonly headers: readonly HeaderRow[];
}

export const EMPTY_SETTINGS: SettingsDraft = { body: new Map(), kept: new Map(), headers: [] };

/** The form for settings as stored: each one the model takes as its field's text, the rest kept. */
export function settingsDraftOf(
  settings: EntrySettings | undefined,
  taken: readonly SettingDeclaration[],
): SettingsDraft {
  const takes = new Set(taken.map((setting) => setting.key));
  const stored = Object.entries(settings?.body ?? {});
  return {
    body: new Map(
      stored.filter(([key]) => takes.has(key)).map(([key, value]) => [key, settingTextOf(value)]),
    ),
    kept: new Map(stored.filter(([key]) => !takes.has(key))),
    headers: headerRowsOf(settings?.headers),
  };
}

/**
 * Where a settings problem is said: under one setting's field (`body.<key>`), under the settings
 * as a whole (`body`: a key no field shows, such as one Rogo owns), or under the headers.
 */
export type SettingsField = 'body' | 'headers' | `body.${string}`;
export type SettingsProblems = Partial<Record<SettingsField, string>>;

export function settingField(key: string): `body.${string}` {
  return `body.${key}`;
}

/** The field a refusal's path (`settings.<part>.<key>`, minus `settings`) is about. */
export function settingsFieldOf(segment: unknown): 'body' | 'headers' {
  return segment === 'headers' ? 'headers' : 'body';
}

export type SettingsRead =
  | { readonly ok: true; readonly settings: EntrySettings }
  | { readonly ok: false; readonly problems: SettingsProblems };

/**
 * The settings the form says: each setting the model takes as typed, the kept ones as stored,
 * and the headers. Nothing set is `{}`. What is wrong is said under its field.
 */
export function readSettings(
  draft: SettingsDraft,
  taken: readonly SettingDeclaration[],
): SettingsRead {
  const problems: [SettingsField, string][] = [];
  const body: [string, SettingValue][] = [];
  for (const declared of taken) {
    const read = readSetting(declared, draft.body.get(declared.key) ?? '');
    if (!read.ok) problems.push([settingField(declared.key), read.problem]);
    else if (read.value !== undefined) body.push([declared.key, read.value]);
  }
  body.push(...draft.kept);
  const headers = readHeaders(draft.headers);
  if (!headers.ok) problems.push(['headers', headers.problem]);
  if (problems.length > 0 || !headers.ok)
    return { ok: false, problems: Object.fromEntries(problems) };

  const parsed = entrySettingsSchema.safeParse({
    ...(body.length > 0 && { body: Object.fromEntries(body) }),
    ...(Object.keys(headers.headers).length > 0 && { headers: headers.headers }),
  });
  if (parsed.success) return { ok: true, settings: parsed.data };
  const refused = parsed.error.issues.map((issue): [SettingsField, string] => [
    settingsFieldOf(issue.path[0]),
    issue.message,
  ]);
  return { ok: false, problems: Object.fromEntries(refused.toReversed()) };
}

/**
 * The kept settings, each refused under its row: settings sent with one the model does not take
 * are refused by the api, so each must be removed before new ones are saved.
 */
export function keptProblems(draft: SettingsDraft): SettingsProblems {
  return Object.fromEntries(
    [...draft.kept.keys()].map((key) => [
      settingField(key),
      `This model no longer takes '${key}': remove it to save.`,
    ]),
  );
}

// ── Whether anything changed ────────────────────────────────────────────────

// Keys sorted at every depth, so settings typed in another order are the same settings.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, inner]) => [key, canonical(inner)]),
  );
}

/** Whether two JSON values say the same thing, key order aside. */
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** A provider's settings or an entry's: request fields (an entry only) and headers. */
interface AnySettings {
  readonly body?: Readonly<Record<string, unknown>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

function normalised(settings: AnySettings | undefined): AnySettings {
  const body = settings?.body;
  const headers = settings?.headers;
  return {
    ...(body !== undefined && Object.keys(body).length > 0 && { body }),
    ...(headers !== undefined && Object.keys(headers).length > 0 && { headers }),
  };
}

/** Whether two settings say the same thing: an empty object is no object, key order aside. */
export function sameSettings(a: AnySettings | undefined, b: AnySettings | undefined): boolean {
  return sameJson(normalised(a), normalised(b));
}

/** Whether the settings set anything at all. */
export function hasSettings(settings: AnySettings | undefined): boolean {
  return Object.keys(normalised(settings)).length > 0;
}
