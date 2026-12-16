// A model entry that is a preset (_plans/llm-provider-design/design.md, D8, D15; R22, R42), as
// the entry dialog edits it: a slug (its served name is `@preset/<slug>`, fixed once it exists),
// a chain of model ids — the first the model asked for, the rest what the provider falls back to,
// one to ten — and parameters sent with the chain. Saving the entry writes the preset on the
// provider; the checks here are the schema's, so the form refuses what the api would.

import { type EntryPreset, entryPresetSchema, presetSlugSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { sameJson } from '@/models/lib/modelSettings';

/** The preset as the form holds it: the chain as picked, the parameters as typed. */
export interface PresetDraft {
  readonly slug: string;
  readonly models: readonly string[];
  readonly parameters: string;
}

export type PresetField = 'slug' | 'chain' | 'parameters';
export type PresetProblems = Partial<Record<PresetField, string>>;

export type PresetRead =
  | { readonly ok: true; readonly preset: EntryPreset }
  | { readonly ok: false; readonly problems: PresetProblems };

/** The most models a chain holds: the model asked for and nine to fall back to. */
export const CHAIN_LIMIT = 10;

export const EMPTY_PRESET: PresetDraft = { slug: '', models: [], parameters: '' };

/** The served name a preset is asked for by. */
export function presetServedName(slug: string): string {
  return `@preset/${slug}`;
}

export function presetDraftOf(preset: EntryPreset): PresetDraft {
  return {
    slug: preset.slug,
    models: [...preset.models],
    parameters:
      Object.keys(preset.parameters).length === 0 ? '' : JSON.stringify(preset.parameters, null, 2),
  };
}

type Parameters =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly problem: string };

function parametersOf(text: string): Parameters {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: {} };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { ok: false, problem: 'Not JSON. Write an object, e.g. { "temperature": 0.2 }.' };
  }
  return isRecord(value)
    ? { ok: true, value }
    : { ok: false, problem: 'Write an object, e.g. { "temperature": 0.2 }.' };
}

function chainProblem(models: readonly string[]): string | undefined {
  if (models.length === 0) return 'Add the model asked for.';
  if (models.length > CHAIN_LIMIT) return `At most ${String(CHAIN_LIMIT)} models.`;
  return undefined;
}

const FIELD_OF_PATH = new Map<string, PresetField>([
  ['slug', 'slug'],
  ['models', 'chain'],
  ['parameters', 'parameters'],
]);

/** The field a refusal's path (`preset.<field>…`, minus `preset`) is about. */
export function presetFieldOf(segment: unknown): PresetField {
  return FIELD_OF_PATH.get(String(segment)) ?? 'parameters';
}

/** The preset the form says, or what is wrong with each part of it. */
export function readPreset(draft: PresetDraft): PresetRead {
  const problems: PresetProblems = {};
  const slug = presetSlugSchema.safeParse(draft.slug.trim());
  if (!slug.success) {
    problems.slug =
      draft.slug.trim() === ''
        ? 'Name the preset.'
        : (slug.error.issues[0]?.message ?? 'Check the slug.');
  }
  const chain = chainProblem(draft.models);
  if (chain !== undefined) problems.chain = chain;
  const parameters = parametersOf(draft.parameters);
  if (!parameters.ok) problems.parameters = parameters.problem;
  if (Object.keys(problems).length > 0 || !parameters.ok) return { ok: false, problems };

  const parsed = entryPresetSchema.safeParse({
    slug: draft.slug.trim(),
    models: draft.models,
    parameters: parameters.value,
  });
  if (parsed.success) return { ok: true, preset: parsed.data };
  for (const issue of parsed.error.issues) {
    const field = presetFieldOf(issue.path[0]);
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    problems[field] ??= issue.message;
  }
  return { ok: false, problems };
}

/** Whether two presets say the same: the chain in order, the parameters key order aside. */
export function samePreset(a: EntryPreset, b: EntryPreset): boolean {
  return (
    a.slug === b.slug &&
    a.models.join('\n') === b.models.join('\n') &&
    sameJson(a.parameters, b.parameters)
  );
}

/** The chain with a model added at its end: not twice, never past the limit. */
export function addToChain(models: readonly string[], model: string): string[] {
  const id = model.trim();
  if (id === '' || models.includes(id) || models.length >= CHAIN_LIMIT) return [...models];
  return [...models, id];
}

/** The chain with one model moved a place up (-1) or down (1); unchanged at either end. */
export function moveInChain(models: readonly string[], index: number, by: -1 | 1): string[] {
  const to = index + by;
  if (index < 0 || index >= models.length || to < 0 || to >= models.length) return [...models];
  const moved = [...models];
  const [taken] = moved.splice(index, 1);
  if (taken !== undefined) moved.splice(to, 0, taken);
  return moved;
}
