// The boot's read of what each seeded entry's model takes (implementation plan
// 5b.3): seeded entries never go through a save, so without this their
// `supported_settings` would stay null — the kind's whole set — on a provider
// that publishes less. For each seeded entry on a kind that publishes it, the
// provider's catalogue is read once per provider, and the entry's narrowed set
// is worked out the way a save works it out. Only an entry whose set moved is
// returned; the caller writes it and records the change.

import type { DiscoveredModel, EntryPreset, Wire } from '@rogo/api-schemas';

import { sameJson } from '../src/models/core/domain/providers/changes.js';
import { providerKind } from '../src/models/core/domain/providers/kinds.js';
import type { ProviderKind } from '../src/models/core/domain/providers/provider.js';
import { chainSettings, narrowedSettings } from '../src/models/core/domain/providers/settings.js';

export interface SeededEntry {
  readonly entryId: string;
  readonly kind: ProviderKind;
  readonly wire: Wire;
  readonly servedName: string;
  readonly preset: EntryPreset | null;
  readonly supportedSettings: readonly string[] | null;
}

export interface SupportedMove {
  readonly entryId: string;
  readonly before: readonly string[] | null;
  readonly after: string[] | null;
}

// Whether the boot asks this kind's catalogue at all.
export function publishes(kind: ProviderKind): boolean {
  return providerKind(kind).publishesSupported;
}

export function supportedMoves(
  entries: readonly SeededEntry[],
  catalogue: readonly DiscoveredModel[],
): SupportedMove[] {
  const listed = (name: string): string[] | null =>
    catalogue.find((model) => model.servedName === name)?.supportedParameters ?? null;
  return entries.flatMap((entry): SupportedMove[] => {
    const published =
      entry.preset === null
        ? listed(entry.servedName)
        : chainSettings(entry.preset.models.map((name) => listed(name)));
    const after = narrowedSettings(entry.kind, entry.wire, published);
    return sameJson(after, entry.supportedSettings)
      ? []
      : [{ entryId: entry.entryId, before: entry.supportedSettings, after }];
  });
}
