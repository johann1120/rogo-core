// The entry dialog's form, without its markup (_plans/llm-provider-design/design.md, D3, D5, D6,
// D8, D15): the draft, the form's own checks in the page's words, an add's body, an edit's body
// (only what changed), and where the api's refusals belong. The api holds the same rules.
//
// An entry is a plain model, or — on a provider whose kind has presets — a preset (D8): its
// served name is then `@preset/<slug>`, never typed, and its chain and parameters ride in the
// body as `preset`, which the api writes on the provider when the entry is saved.
//
// Its request settings are the ones its kind declares on the wire it speaks, narrowed by what
// the provider lists the model takes (plan 5b.8, `@/lib/modelSettings`): on an edit, the list
// the api stored; on an add, what "Fetch models" said of the model picked — of every model in a
// preset's chain — and, for a name typed by hand, every declared setting (the api checks it).

import {
  type CreateModelEntryBody,
  type DiscoveredModel,
  EFFORT_RUNGS,
  type Effort,
  type EntryPreset,
  type ModelEntry,
  type Provider,
  type ProviderKindInfo,
  type SettingDeclaration,
  type UpdateModelEntryBody,
  type Wire,
} from '@rogo/api-schemas';
import {
  chainSupported,
  declaredSettings,
  EMPTY_SETTINGS,
  hasSettings,
  keptProblems,
  readSettings,
  type SettingsDraft,
  type SettingsField,
  sameSettings,
  settingsDraftOf,
  settingsFieldOf,
  takenSettings,
} from '@/models/lib/modelSettings';
import { validationIssuesOf } from '@/models/lib/providersClient';
import { BrowserApiError } from '@/shared/lib/browserApi';

import {
  type PresetDraft,
  type PresetField,
  type PresetProblems,
  presetDraftOf,
  presetFieldOf,
  presetServedName,
  readPreset,
  samePreset,
} from './preset';

export interface EntryDraft {
  readonly servedName: string;
  readonly label: string;
  readonly family: string;
  readonly contextWindow: string;
  /** In rung order; empty is not stated, and every rung passes. */
  readonly levels: readonly Effort[];
  /** Null speaks the provider's. Set on an add only, and never for a preset. */
  readonly wire: Wire | null;
  /** The preset this entry is; null for a plain model. */
  readonly preset: PresetDraft | null;
  readonly settings: SettingsDraft;
  /**
   * What "Fetch models" said each model picked on an add takes, by served name (its
   * `supportedParameters`; null when the provider lists none). Empty on an edit.
   */
  readonly published: ReadonlyMap<string, readonly string[] | null>;
}

export type EntryField =
  | 'servedName'
  | 'label'
  | 'family'
  | 'contextWindow'
  | 'levels'
  | 'wire'
  | SettingsField
  | PresetField;
export type EntryProblems = Partial<Record<EntryField, string>>;

// A typed window: no tokens (blank), a whole number of them, or something else.
type WindowRead = { readonly ok: true; readonly tokens: number | null } | { readonly ok: false };

function windowOf(text: string): WindowRead {
  const digits = text.trim().replaceAll(/[,_\s]/g, '');
  if (digits === '') return { ok: true, tokens: null };
  const tokens = /^\d+$/.test(digits) ? Number(digits) : Number.NaN;
  return tokens > 0 && Number.isSafeInteger(tokens) ? { ok: true, tokens } : { ok: false };
}

export function inRungOrder(levels: readonly Effort[]): Effort[] {
  return EFFORT_RUNGS.filter((rung) => levels.includes(rung));
}

/** The levels with one rung ticked or not, kept in rung order, lowest first. */
export function toggleLevel(levels: readonly Effort[], rung: Effort, on: boolean): Effort[] {
  return EFFORT_RUNGS.filter((each) => (each === rung ? on : levels.includes(each)));
}

/** The wire the entry speaks: its own, else its provider's. A preset speaks its provider's. */
export function entryWire(
  provider: Provider,
  entry: ModelEntry | undefined,
  draft: EntryDraft | undefined,
): Wire {
  if (entry !== undefined) return entry.wire ?? provider.wire;
  // No draft yet, or a preset: the provider's.
  if (draft?.preset !== null) return provider.wire;
  return draft.wire ?? provider.wire;
}

/**
 * What the provider lists the model takes, as far as the form knows: the stored list on an
 * edit; on an add, what the search said of the model picked (a preset: of its chain); null — no
 * list — for a name typed by hand.
 */
export function entrySupported(
  entry: ModelEntry | undefined,
  draft: EntryDraft | undefined,
): readonly string[] | null {
  if (entry !== undefined) return entry.supportedSettings;
  if (draft === undefined) return null;
  if (draft.preset !== null) {
    return chainSupported(draft.preset.models.map((model) => draft.published.get(model) ?? null));
  }
  return draft.published.get(draft.servedName.trim()) ?? null;
}

/** The settings the entry offers: its kind's on the wire it speaks, narrowed by the model. */
export function entryTaken(
  kind: ProviderKindInfo | undefined,
  provider: Provider,
  entry: ModelEntry | undefined,
  draft?: EntryDraft,
): SettingDeclaration[] {
  return takenSettings(
    declaredSettings(kind, entryWire(provider, entry, draft)),
    entrySupported(entry, draft),
  );
}

/**
 * The form as it opens: blank for an add, else the entry, its stored settings split by `taken`
 * into fields and the ones its model no longer takes.
 */
export function entryDraftOf(
  entry: ModelEntry | undefined,
  taken: readonly SettingDeclaration[] = [],
): EntryDraft {
  if (entry === undefined) {
    return {
      servedName: '',
      label: '',
      family: '',
      contextWindow: '',
      levels: [],
      wire: null,
      preset: null,
      settings: EMPTY_SETTINGS,
      published: new Map(),
    };
  }
  return {
    servedName: entry.servedName,
    label: entry.label,
    family: entry.family ?? '',
    contextWindow: entry.contextWindow === null ? '' : String(entry.contextWindow),
    levels: inRungOrder(entry.levels),
    wire: entry.wire,
    preset: entry.preset === null ? null : presetDraftOf(entry.preset),
    settings: settingsDraftOf(entry.settings, taken),
    published: new Map(),
  };
}

/** The draft knowing what the search said a model it listed takes. */
export function withPublished(draft: EntryDraft, model: DiscoveredModel): EntryDraft {
  return {
    ...draft,
    published: new Map(draft.published).set(model.servedName, model.supportedParameters),
  };
}

/**
 * A pick from what the provider serves: its served name and window, and what it takes; the
 * label follows.
 */
export function pickDiscovered(draft: EntryDraft, model: DiscoveredModel): EntryDraft {
  const labelFollows = draft.label.trim() === '' || draft.label === draft.servedName;
  return withPublished(
    {
      ...draft,
      servedName: model.servedName,
      label: labelFollows ? model.servedName : draft.label,
      contextWindow:
        model.contextWindow === null ? draft.contextWindow : String(model.contextWindow),
    },
    model,
  );
}

function servedNameProblem(draft: EntryDraft, provider: Provider): string | undefined {
  const servedName = draft.servedName.trim();
  if (servedName === '') return 'Pick a model above, or type the name the provider serves it as.';
  return provider.entries.some((entry) => entry.servedName === servedName)
    ? `${provider.id} already has a model served as this.`
    : undefined;
}

// A new preset's slug is its served name, so one the provider already has is refused here.
function presetProblems(preset: PresetDraft, provider: Provider, adding: boolean): PresetProblems {
  const read = readPreset(preset);
  const problems: PresetProblems = read.ok ? {} : { ...read.problems };
  const servedName = presetServedName(preset.slug.trim());
  if (
    adding &&
    problems.slug === undefined &&
    provider.entries.some((entry) => entry.servedName === servedName)
  ) {
    problems.slug = `${provider.id} already has this preset.`;
  }
  return problems;
}

/**
 * The form's own checks, in the page's words; the api holds the same rules. `entry` is the one
 * edited, absent on an add; `taken` the settings it offers. A setting the model no longer takes
 * is refused only when settings (or a preset, checked with them) are sent.
 */
export function entryDraftProblems(
  draft: EntryDraft,
  provider: Provider,
  entry: ModelEntry | undefined,
  taken: readonly SettingDeclaration[],
): EntryProblems {
  const adding = entry === undefined;
  const problems: EntryProblems = {};
  if (draft.preset !== null)
    Object.assign(problems, presetProblems(draft.preset, provider, adding));
  else if (adding) {
    const served = servedNameProblem(draft, provider);
    if (served !== undefined) problems.servedName = served;
  }
  if (!adding && draft.label.trim() === '') {
    problems.label = 'Give it a label: agents are named with it.';
  }
  if (!windowOf(draft.contextWindow).ok) {
    problems.contextWindow = 'A whole number of tokens, e.g. 262144.';
  }
  const settings = readSettings(draft.settings, taken);
  if (!settings.ok) Object.assign(problems, settings.problems);
  else if (entry !== undefined) {
    const sent = changesOf(entry, draft, taken) ?? {};
    if ('settings' in sent || 'preset' in sent)
      Object.assign(problems, keptProblems(draft.settings));
  }
  return problems;
}

// The family an edit sends: only while no agent runs the entry, and only when it changed.
function familyChange(entry: ModelEntry, typed: string): Pick<UpdateModelEntryBody, 'family'> {
  const family = typed.trim();
  if (entry.agentCount > 0 || family === (entry.family ?? '')) return {};
  return { family: family === '' ? null : family };
}

function windowChange(
  entry: ModelEntry,
  typed: string,
): Pick<UpdateModelEntryBody, 'contextWindow'> {
  const window = windowOf(typed);
  return window.ok && window.tokens !== entry.contextWindow ? { contextWindow: window.tokens } : {};
}

function levelsChange(
  entry: ModelEntry,
  levels: readonly Effort[],
): Pick<UpdateModelEntryBody, 'levels'> {
  return inRungOrder(entry.levels).join(',') === levels.join(',') ? {} : { levels: [...levels] };
}

function settingsChange(
  entry: ModelEntry,
  draft: SettingsDraft,
  taken: readonly SettingDeclaration[],
): Pick<UpdateModelEntryBody, 'settings'> {
  const settings = readSettings(draft, taken);
  return settings.ok && !sameSettings(settings.settings, entry.settings)
    ? { settings: settings.settings }
    : {};
}

// The preset an edit sends: the chain and parameters, under the slug it has (D15), only when
// they changed — every send writes a new version on the provider.
function presetChange(
  entry: ModelEntry,
  draft: PresetDraft | null,
): Pick<UpdateModelEntryBody, 'preset'> {
  if (entry.preset === null || draft === null) return {};
  const read = readPreset({ ...draft, slug: entry.preset.slug });
  return read.ok && !samePreset(read.preset, entry.preset) ? { preset: read.preset } : {};
}

/** An edit's body: what differs from the entry as it is. Null when nothing does. */
export function changesOf(
  entry: ModelEntry,
  draft: EntryDraft,
  taken: readonly SettingDeclaration[],
): UpdateModelEntryBody | null {
  const label = draft.label.trim();
  const body: UpdateModelEntryBody = {
    ...(label === entry.label ? {} : { label }),
    ...familyChange(entry, draft.family),
    ...windowChange(entry, draft.contextWindow),
    ...levelsChange(entry, draft.levels),
    ...presetChange(entry, draft.preset),
    ...settingsChange(entry, draft.settings, taken),
  };
  return Object.keys(body).length === 0 ? null : body;
}

function presetOf(draft: EntryDraft): EntryPreset | null {
  if (draft.preset === null) return null;
  const read = readPreset(draft.preset);
  return read.ok ? read.preset : null;
}

/**
 * A new entry's body: what was typed, a blank label taking the served name (a preset's slug),
 * and the levels, the wire and the settings only when they say something. A preset is asked for
 * by `@preset/<slug>` and carries its chain and parameters; it speaks its provider's wire.
 */
export function newEntryBody(
  draft: EntryDraft,
  provider: Provider,
  taken: readonly SettingDeclaration[],
): CreateModelEntryBody {
  const preset = presetOf(draft);
  const servedName = preset === null ? draft.servedName.trim() : presetServedName(preset.slug);
  const family = draft.family.trim();
  const window = windowOf(draft.contextWindow);
  const settings = readSettings(draft.settings, taken);
  const wire = preset === null ? draft.wire : null;
  return {
    servedName,
    label: draft.label.trim() === '' ? (preset?.slug ?? servedName) : draft.label.trim(),
    ...(family !== '' && { family }),
    ...(window.ok && window.tokens !== null && { contextWindow: window.tokens }),
    ...(draft.levels.length > 0 && { levels: [...draft.levels] }),
    ...(wire !== null && wire !== provider.wire && { wire }),
    ...(preset !== null && { preset }),
    ...(settings.ok && hasSettings(settings.settings) && { settings: settings.settings }),
  };
}

const FIELD_OF_PATH = new Map<string, EntryField>([
  ['servedName', 'servedName'],
  ['label', 'label'],
  ['family', 'family'],
  ['contextWindow', 'contextWindow'],
  ['levels', 'levels'],
  ['wire', 'wire'],
]);

function fieldOfPath(first: unknown, second: unknown): EntryField | undefined {
  if (first === 'settings') return settingsFieldOf(second);
  if (first === 'preset') return presetFieldOf(second);
  return FIELD_OF_PATH.get(String(first));
}

/**
 * The api's refusals, under the field they are about. A 409 on an add is the served name (a
 * preset's slug); on an edit it is the label (two agents, one name), the family (fixed once
 * used), the levels (one an agent's effort uses) or the settings (an agent on the entry runs
 * where they are not sent) — whichever the edit changed, else the line under the form. A preset
 * the provider refused to write, and a setting the model does not take, are said there too, in
 * the api's words.
 */
export function refusalProblems(
  error: unknown,
  body: UpdateModelEntryBody | null,
  providerId: string,
  preset: boolean,
): EntryProblems | null {
  if (error instanceof BrowserApiError && error.status === 409) {
    if (body === null) {
      return preset
        ? { slug: `${providerId} already has this preset.` }
        : { servedName: `${providerId} already has a model served as this.` };
    }
    const changed = (['label', 'family', 'levels', 'settings'] as const).filter(
      (field) => field in body,
    );
    const [only] = changed;
    if (changed.length !== 1 || only === undefined) return null;
    const refused: EntryProblems = { [only === 'settings' ? 'body' : only]: error.message };
    return refused;
  }
  const problems: EntryProblems = {};
  for (const [path, message] of validationIssuesOf(error)) {
    const field = fieldOfPath(path[0], path[1]);
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    if (field !== undefined) problems[field] ??= message;
  }
  return Object.keys(problems).length === 0 ? null : problems;
}
