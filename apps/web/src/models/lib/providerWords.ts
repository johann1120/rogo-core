// The words the Providers page and the agent form use for what the api states as ids: the wire
// a provider or a model speaks (llm-provider-design D6) and the levels a model takes (D5). A
// kind's facts — its name, its default wire, the account fields it takes — are never written
// here (R13): they come from `GET /api/providers/kinds`, and the lookups below only read them.

import {
  EFFORT_RUNGS,
  type Effort,
  type EntryPreset,
  type PresetWritten,
  type ProviderAccount,
  type ProviderKind,
  type ProviderKindInfo,
  type Wire,
} from '@rogo/api-schemas';

/** A kind's name as the api serves it; the id itself for a kind it does not list. */
export function kindName(kinds: readonly ProviderKindInfo[], kind: ProviderKind): string {
  return kinds.find((info) => info.kind === kind)?.displayName ?? kind;
}

/** Whether the api says this kind takes the account field (a `workspace`, today). */
export function takesAccountField(
  kinds: readonly ProviderKindInfo[],
  kind: ProviderKind,
  field: keyof ProviderAccount,
): boolean {
  return kinds.find((info) => info.kind === kind)?.accountFields.includes(field) ?? false;
}

/**
 * Whether the api says the wire is one of the kind's decision-model wires (System One on
 * OpenRouter and TypeSafe, today): called by Decide alone, so an entry on it takes no levels and
 * is never a preset. No while the kind is unknown.
 */
export function isDecisionWire(kind: ProviderKindInfo | undefined, wire: Wire): boolean {
  return kind?.decisionWires.includes(wire) ?? false;
}

export const WIRE_LABEL = new Map<Wire, string>([
  ['chat_completions', 'Chat Completions'],
  ['responses', 'Responses'],
  ['anthropic_messages', 'Anthropic Messages'],
  ['system_one', 'System One'],
]);

export function wireWords(wire: Wire): string {
  return WIRE_LABEL.get(wire) ?? wire;
}

/**
 * A model's levels in a few words: `any` when none is stated (every rung passes), `all` for
 * the seven, `low … high` for an unbroken run of three or more, else the rungs listed.
 */
export function levelsWords(levels: readonly Effort[]): string {
  if (levels.length === 0) return 'any';
  const ordered = EFFORT_RUNGS.filter((rung) => levels.includes(rung));
  if (ordered.length === EFFORT_RUNGS.length) return 'all';
  const first = ordered[0];
  const last = ordered.at(-1);
  if (first === undefined || last === undefined) return 'any';
  const span = EFFORT_RUNGS.indexOf(last) - EFFORT_RUNGS.indexOf(first) + 1;
  return ordered.length >= 3 && span === ordered.length ? `${first} … ${last}` : ordered.join(', ');
}

/** Tokens, grouped: 262,144. The same on the server and in the browser. */
export function windowWords(tokens: number): string {
  return new Intl.NumberFormat('en-US').format(tokens);
}

/**
 * A preset entry's chain in a few words (D8): `Preset · qwen/qwen3.8-flash → 2 fallbacks`, the
 * model asked for and how many the provider falls back to.
 */
export function presetWords(preset: EntryPreset): string {
  const [first] = preset.models;
  const fallbacks = preset.models.length - 1;
  const asked = `Preset · ${first ?? '—'}`;
  if (fallbacks === 0) return asked;
  return `${asked} → ${String(fallbacks)} ${fallbacks === 1 ? 'fallback' : 'fallbacks'}`;
}

/** What a save did to a preset, when the api said: a version written, or none needed. */
export function presetWrittenWords(written?: PresetWritten): string | null {
  if (written === undefined) return null;
  return written === null ? 'Preset unchanged.' : `Wrote preset version ${written.versionId}.`;
}

/**
 * Why a save could not read what the provider lists the model takes (plan 5b.3), when the api
 * said: the settings it takes were checked against the list stored before, and kept.
 */
export function catalogueUnreadWords(providerId: string, why?: string | null): string | null {
  if (why === undefined || why === null) return null;
  return `${providerId}’s list of what the model takes could not be read (${why}): the list stored before was kept, and the settings were checked against it.`;
}
