// A preset as a model entry (_plans/llm-provider-design/design.md, D8, D15;
// requirements R22, R42): what Rogo writes to the provider for it, whether the
// provider already runs exactly that, and the refusals a save of one meets.
//
// The provider keeps versions: every write is a new designated version, and a
// run always takes the designated one (no pinning — implementation plan, Phase 3
// findings). So Rogo writes only when the designated version is not already the
// entry's chain and parameters: a save that changes nothing, and every boot's
// seed, add no version.
//
// Pure: the provider's preset API is `IProviderPresets` (`core/ports`).

import type { EntryPreset, ProviderKind } from '@rogo/api-schemas';

import { sameJson } from './changes.js';
import { providerKind } from './kinds.js';
import { type ProviderRecord, presetServedName } from './provider.js';

// A preset version's configuration as the provider keeps it — OpenRouter's
// `designated_version.config`: the chain as `model` (its first) and `models`,
// and the other parameters beside them.
export type PresetConfig = Readonly<Record<string, unknown>>;

// The version the provider runs now.
export interface DesignatedPreset {
  readonly versionId: string;
  // The provider's version number, when it gives one.
  readonly version: number | null;
  readonly config: PresetConfig;
  // A version carries a system prompt beside its config. Rogo's presets set
  // none, so a version with one is not Rogo's.
  readonly systemPrompt: string | null;
}

// A provider whose presets can be read and written: one with a URL on this box.
export type PresetTarget = Pick<ProviderRecord, 'id' | 'keyed'> & { readonly baseURL: string };

// What the provider is given for the entry's preset: exactly the shape it
// hands back as the designated version's config, so the two compare.
export function presetConfigOf(preset: EntryPreset): PresetConfig {
  return { ...preset.parameters, model: preset.models[0], models: [...preset.models] };
}

// Whether the provider must be written to: it has no version yet, or the
// designated one is another chain or other parameters (key order means
// nothing, the chain's order does), or carries a system prompt Rogo never
// wrote.
export function presetDiffers(desired: PresetConfig, designated: DesignatedPreset | null): boolean {
  if (designated === null) return true;
  if (designated.systemPrompt !== null && designated.systemPrompt !== '') return true;
  return !sameJson(desired, designated.config);
}

const PRESET_PREFIX = presetServedName('');

function kindReason(kind: ProviderKind): string | null {
  const declared = providerKind(kind);
  if (declared.presets) return null;
  return (
    `${declared.displayName} providers have no presets: add the entry without one, under the ` +
    `name the provider serves the model as.`
  );
}

// Why a new entry cannot be created with this preset (or without one), or null.
// A preset is its kind's (R22) and is served as `@preset/<slug>` (D8): the body
// names that served name, and a different one is refused rather than replaced.
// On a kind with presets, a served name that names a preset brings its preset:
// Rogo writes every preset it runs, none is typed on the provider by hand (R42).
export function newEntryPresetReason(
  kind: ProviderKind,
  servedName: string,
  preset: EntryPreset | null,
): string | null {
  if (preset === null) {
    if (!providerKind(kind).presets || !servedName.startsWith(PRESET_PREFIX)) return null;
    return (
      `'${servedName}' names a preset, and Rogo writes every preset it runs: send the preset ` +
      `(slug, chain, parameters) with the entry.`
    );
  }
  const reason = kindReason(kind);
  if (reason !== null) return reason;
  const expected = presetServedName(preset.slug);
  if (servedName === expected) return null;
  return (
    `A preset entry is served as '${expected}': the served name '${servedName}' is not that. ` +
    `Send '${expected}' as the served name, or another slug.`
  );
}

// Why an entry's preset cannot be set to this one, or null. The chain and the
// parameters may change; the slug is the served name, and that never changes
// (D15) — a preset under another slug is a new entry.
export function presetEditReason(
  kind: ProviderKind,
  servedName: string,
  preset: EntryPreset,
): string | null {
  const reason = kindReason(kind);
  if (reason !== null) return reason;
  const expected = presetServedName(preset.slug);
  if (servedName === expected) return null;
  return (
    `A preset's slug is its entry's served name, which never changes: '${servedName}' is not ` +
    `'${expected}'. A preset under another slug is a new entry.`
  );
}
