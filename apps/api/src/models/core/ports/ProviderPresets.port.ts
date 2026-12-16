import type { EntryPreset, PresetWritten, ProviderKind } from '@rogo/api-schemas';

import type { ErrorClass } from '../domain/providers/errors.js';
import {
  type DesignatedPreset,
  type PresetConfig,
  type PresetTarget,
  presetConfigOf,
  presetDiffers,
} from '../domain/providers/presets.js';

// A provider kind's preset API (_plans/llm-provider-design/design.md, D8; R22,
// R42): the version a preset runs now, and writing a new one. Registered per
// kind, for the kinds whose declaration says they have presets
// (`domain/providers/kinds.ts`); OpenRouter's is
// `infrastructure/providers/openrouter/presets.ts`.
//
// The key is the box's env, read per call and sent only to the provider's own
// URL, only when the provider is keyed: its management key
// (`ROGO_PROVIDER_<ID>_MANAGEMENT_KEY`) when the env sets one, else its own
// (`ROGO_PROVIDER_<ID>_KEY`). It is never returned, logged, or put in an error.

// The preset API could not be asked, or refused. The message names the URL,
// and the provider's status and what it said (at most 300 characters) when it
// answered; the class says which kind of failure it was (D10).
export class PresetApiError extends Error {
  constructor(
    readonly url: string,
    message: string,
    readonly status: number | null,
    readonly errorClass: ErrorClass,
  ) {
    super(message);
    this.name = 'PresetApiError';
  }
}

export interface IProviderPresets {
  // Whether this box holds a key to read and write the provider's presets
  // with: its management key or its own, non-empty.
  keySet(providerId: string): boolean;
  // The designated version, or null when the provider has no preset by that
  // slug (or one with no version). Throws `PresetApiError`.
  designated(provider: PresetTarget, slug: string): Promise<DesignatedPreset | null>;
  // Writes `config` as a new version, which the provider designates at once;
  // the preset is created when it does not exist. Throws `PresetApiError`.
  write(provider: PresetTarget, slug: string, config: PresetConfig): Promise<{ versionId: string }>;
}

// Brings the provider's preset to the entry's: reads the designated version
// and writes one only when it differs (`presetDiffers`), so saving what the
// provider already runs, and every boot, add no version. Null when nothing was
// written. Throws `PresetApiError`.
export async function syncPreset(
  presets: Pick<IProviderPresets, 'designated' | 'write'>,
  provider: PresetTarget,
  preset: EntryPreset,
): Promise<PresetWritten> {
  const desired = presetConfigOf(preset);
  const designated = await presets.designated(provider, preset.slug);
  if (!presetDiffers(desired, designated)) return null;
  return await presets.write(provider, preset.slug, desired);
}

const _impls = new Map<ProviderKind, IProviderPresets>();

export function registerProviderPresets(kind: ProviderKind, impl: IProviderPresets): void {
  _impls.set(kind, impl);
}

export function getProviderPresets(kind: ProviderKind): IProviderPresets {
  const impl = _impls.get(kind);
  if (impl === undefined) {
    throw new Error(
      `IProviderPresets not wired for provider kind '${kind}'. Call wireSharedPorts() first.`,
    );
  }
  return impl;
}

// The kind's preset API, or undefined for a kind with none registered.
export function findProviderPresets(kind: ProviderKind): IProviderPresets | undefined {
  return _impls.get(kind);
}

export function resetProviderPresets(): void {
  _impls.clear();
}
