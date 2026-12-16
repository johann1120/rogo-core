// What a model entry may be sent (implementation plan 5b, `_docs/model-settings.md`):
// its kind declares every setting it takes per request format, and the model
// narrows that where its provider publishes what each model takes. Nothing is
// stored that is not sent: a setting outside that set, or of the wrong type,
// is refused on save, naming the key and what is taken.
//
// Pure. The caller reads the catalogue and the rows.

import type { Effort, SettingDeclaration, Wire } from '@rogo/api-schemas';

import {
  type HarnessId,
  harnessCapabilities,
  type Mode,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import { formatLevels, kindFormat, providerKind } from './kinds.js';
import { type ModelEntryRecord, modelRefOf, type ProviderKind } from './provider.js';

// Why a provider or entry of this kind cannot speak this format, or null: a
// format its kind has not built has no reasoning spelling and no settings, so
// every run on it would fail (plan 6: nothing is stored that is not sent).
export function formatReason(kind: ProviderKind, wire: Wire, what: string): string | null {
  if (kindFormat(kind, wire) !== null) return null;
  const built = Object.keys(providerKind(kind).formats).join(', ');
  return `${what} cannot speak '${wire}': provider kind '${kind}' has no such format built. It speaks: ${built}.`;
}

// Why a provider or entry of this kind cannot speak this wire, or null
// (_plans/jev/jev-openrouter-and-fallback.md 1.2): a format its kind has built,
// or one of its decision wires. An entry on a decision wire takes no preset and
// no levels: the System One call sends neither, so a preset would be written to
// the provider and never run, and levels would go unchecked (`formatLevels`
// reads every rung on a wire with no format). A provider takes a decision wire
// only as its kind's default, since its entries inherit its wire. The agent
// route keeps `formatReason`, which refuses every decision wire.
export function wireReason(
  kind: ProviderKind,
  wire: Wire,
  what: string,
  on: 'provider' | Pick<ModelEntryRecord, 'preset' | 'levels'>,
): string | null {
  if (kindFormat(kind, wire) !== null) return null;
  const declared = providerKind(kind);
  const decision = declared.decisionWires.filter(
    (each) => on !== 'provider' || each === declared.defaultWire,
  );
  if (decision.includes(wire)) {
    if (on === 'provider') return null;
    if (on.preset !== null) {
      return `${what} cannot be a preset on the '${wire}' decision wire: a decision model is sent its served name, never a preset. Add it without one.`;
    }
    if (on.levels.length === 0) return null;
    const levels = on.levels.map((level) => `'${level}'`).join(', ');
    return `${what} cannot take ${levels} on the '${wire}' decision wire: a decision model is sent no effort, so it takes no levels.`;
  }
  const speaks = [...Object.keys(declared.formats), ...decision].join(', ');
  if (on === 'provider' && declared.decisionWires.includes(wire)) {
    return `${what} cannot speak '${wire}': it is a decision wire of provider kind '${kind}', set on a model entry, never on the provider, whose wire every entry without one of its own takes. It speaks: ${speaks}.`;
  }
  return `${what} cannot speak '${wire}': provider kind '${kind}' has no such format built. It speaks: ${speaks}.`;
}

// Why these levels cannot be said on the format, or null (plan 6.2).
export function levelsReason(
  kind: ProviderKind,
  wire: Wire,
  levels: readonly Effort[],
  what: string,
): string | null {
  const says = formatLevels(kind, wire);
  const unsaid = levels.filter((level) => !says.includes(level)).map((level) => `'${level}'`);
  return unsaid.length === 0
    ? null
    : `${what} cannot take ${unsaid.join(', ')} on the '${wire}' format. It says: ${says.join(', ')}.`;
}

// The settings a kind takes on a format; empty when it declares none there.
export function declaredSettings(kind: ProviderKind, wire: Wire): readonly SettingDeclaration[] {
  return kindFormat(kind, wire)?.settings ?? [];
}

// What a model takes of its kind's declared settings, from what its provider
// publishes for it: the kind's model parameters it lists. Gateway fields are
// the provider's and never narrowed, so they are not kept here. Null when the
// provider published nothing for it: the kind's whole set holds.
export function narrowedSettings(
  kind: ProviderKind,
  wire: Wire,
  published: readonly string[] | null,
): string[] | null {
  if (published === null) return null;
  return declaredSettings(kind, wire)
    .filter((s) => !s.gateway && published.includes(s.key))
    .map((s) => s.key);
}

// A preset's chain takes what every model in it takes: one parameter set goes
// to whichever model answers. A model whose list is unknown narrows nothing;
// null when none is known.
export function chainSettings(lists: readonly (readonly string[] | null)[]): string[] | null {
  const known = lists.filter((list): list is readonly string[] => list !== null);
  const [first, ...rest] = known;
  if (first === undefined) return null;
  return first.filter((key) => rest.every((list) => list.includes(key)));
}

// Whether a declared setting is taken, given the model's narrowed set.
function taken(declared: SettingDeclaration, supported: readonly string[] | null): boolean {
  return declared.gateway || supported === null || supported.includes(declared.key);
}

// The keys a model takes: its kind's on its format, narrowed.
export function takenSettings(
  kind: ProviderKind,
  wire: Wire,
  supported: readonly string[] | null,
): string[] {
  return declaredSettings(kind, wire)
    .filter((s) => taken(s, supported))
    .map((s) => s.key);
}

// A number within the declared range; whole when declared an integer.
function numberReason(declared: SettingDeclaration, value: unknown): string | null {
  const { key, type, min, max } = declared;
  if (typeof value !== 'number' || !Number.isFinite(value)) return `'${key}' is a number.`;
  if (type === 'integer' && !Number.isInteger(value)) return `'${key}' is a whole number.`;
  if (min !== null && value < min) return `'${key}' is at least ${String(min)}.`;
  if (max !== null && value > max) return `'${key}' is at most ${String(max)}.`;
  return null;
}

function typeReason(declared: SettingDeclaration, value: unknown): string | null {
  const { key, type } = declared;
  switch (type) {
    case 'boolean': {
      return typeof value === 'boolean' ? null : `'${key}' is true or false.`;
    }
    case 'string_list': {
      return Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? null
        : `'${key}' is a list of strings.`;
    }
    case 'object': {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? null
        : `'${key}' is an object.`;
    }
    case 'number':
    case 'integer': {
      return numberReason(declared, value);
    }
  }
}

export interface SettingsSubject {
  readonly kind: ProviderKind;
  readonly wire: Wire;
  // The model's narrowed set (`model_entries.supported_settings`).
  readonly supported: readonly string[] | null;
  // Named in the refusal: "model entry 'openrouter/x'", "the preset's parameters".
  readonly what: string;
}

// Why these settings are refused for the model, or null when every key is one
// it takes and every value is of its declared type.
export function settingsReason(
  subject: SettingsSubject,
  body: Readonly<Record<string, unknown>>,
): string | null {
  const { kind, wire, supported, what } = subject;
  const values = new Map(Object.entries(body));
  if (values.size === 0) return null;
  const declared = new Map(declaredSettings(kind, wire).map((s) => [s.key, s]));
  const takes = takenSettings(kind, wire, supported);
  const takesText = takes.length === 0 ? 'none' : takes.join(', ');
  for (const [key, value] of values) {
    const declaration = declared.get(key);
    if (declaration === undefined) {
      const format = declared.size === 0 ? ` on the '${wire}' format` : '';
      return (
        `${what} cannot take '${key}': provider kind '${kind}' declares no such setting${format}. ` +
        `It takes: ${takesText}.`
      );
    }
    if (!taken(declaration, supported)) {
      return (
        `${what} cannot take '${key}': its provider does not list it for this model. ` +
        `It takes: ${takesText}.`
      );
    }
    const wrong = typeReason(declaration, value);
    if (wrong !== null) return `${what}: ${wrong}`;
  }
  return null;
}

// The stored settings a model no longer takes after its provider's list
// changed (plan 5b.3): reported, never removed.
export function untakenSettings(
  kind: ProviderKind,
  wire: Wire,
  supported: readonly string[] | null,
  body: Readonly<Record<string, unknown>>,
): string[] {
  const takes = new Set(takenSettings(kind, wire, supported));
  return Object.keys(body).filter((key) => !takes.has(key));
}

// The headers that carry the provider's key, per format (plan 6.2): the env's
// credential goes in `authorization` on every format (the settings schema
// refuses it outright), and in `x-api-key` on Anthropic Messages. A header
// setting by either name would replace the key.
const KEY_HEADERS: ReadonlyMap<Wire, readonly string[]> = new Map<Wire, readonly string[]>([
  ['chat_completions', ['authorization']],
  ['responses', ['authorization']],
  ['anthropic_messages', ['authorization', 'x-api-key']],
  // System One's bearer key, TypeSafe's or OpenRouter's (jev 2.1).
  ['system_one', ['authorization']],
]);

// Why these headers cannot be sent on any of the formats, or null.
export function keyHeaderReason(
  wires: readonly Wire[],
  headers: Readonly<Record<string, string>>,
  what: string,
): string | null {
  for (const wire of wires) {
    const owned = KEY_HEADERS.get(wire) ?? [];
    const found = Object.keys(headers).find((name) => owned.includes(name.toLowerCase()));
    if (found !== undefined) {
      return `${what}: '${found}' carries the provider's key on the '${wire}' format; it cannot be a header setting.`;
    }
  }
  return null;
}

// Whether a harness in a mode delivers an entry's request settings (plan
// 5b.5): only where Rogo writes the run's own configuration.
export function carriesSettings(harness: HarnessId, mode: Mode | null): boolean {
  return mode !== null && harnessCapabilities(harness).settingsModes.includes(mode);
}

// The request settings an entry holds, by key.
export function settingKeys(entry: Pick<ModelEntryRecord, 'settings'>): string[] {
  return Object.keys(entry.settings.body ?? {});
}

// Why an agent in this harness and mode cannot run an entry that holds
// settings: they would be stored and never sent.
export function uncarriedSettingsReason(
  agent: { readonly harness: HarnessId; readonly mode: Mode | null; readonly name?: string },
  entry: Pick<ModelEntryRecord, 'providerId' | 'servedName' | 'settings'>,
): string {
  const who = agent.name === undefined ? 'An agent' : `Agent '${agent.name}'`;
  return (
    `${who} on harness '${agent.harness}' in mode '${agent.mode ?? 'none'}' cannot carry the request ` +
    `settings of model entry '${modelRefOf(entry)}' (${settingKeys(entry).join(', ')}): they would ` +
    `be stored and never sent. Use an entry without settings, or a mode that carries them.`
  );
}
