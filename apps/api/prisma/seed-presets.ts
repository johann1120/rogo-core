// The boot's preset sync (_plans/llm-provider-design/design.md, D8, R42;
// implementation plan 3.2): every seeded entry that is a preset has its preset
// brought to its row on the provider — the designated version read, a version
// written only when it differs — so a boot that changes nothing writes nothing,
// and the seed stays idempotent. The row, not `seed-agents.ts`, is the source:
// once an entry exists its preset is the environment's to edit (D15), and an
// edit made in the UI is not undone by the next boot.
//
// Skipped, silently: a kind without presets, a provider that is not keyed, has
// no URL on this box, or whose key (or management key) this box does not hold.
// A failure is logged and never fails the boot.

import type { EntryPreset } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { providerKind } from '../src/models/core/domain/providers/kinds.js';
import type { ProviderKind, ProviderRecord } from '../src/models/core/domain/providers/provider.js';
import {
  type IProviderPresets,
  syncPreset,
} from '../src/models/core/ports/ProviderPresets.port.js';

export interface SeededPreset {
  readonly entryId: string;
  readonly provider: Pick<ProviderRecord, 'id' | 'kind' | 'keyed' | 'baseURL'>;
  readonly preset: EntryPreset;
}

export type PresetSyncOutcome =
  | { readonly outcome: 'skipped' | 'unchanged' }
  | { readonly outcome: 'written'; readonly versionId: string }
  | { readonly outcome: 'failed'; readonly error: string };

export type PresetSync = { readonly entryId: string; readonly slug: string } & PresetSyncOutcome;

export async function syncSeededPresets(
  seeded: readonly SeededPreset[],
  presetsFor: (kind: ProviderKind) => IProviderPresets | undefined,
  log: Pick<Console, 'info' | 'warn'>,
): Promise<PresetSync[]> {
  const results: PresetSync[] = [];
  for (const { entryId, provider, preset } of seeded) {
    const named = { entryId, slug: preset.slug };
    const presets = providerKind(provider.kind).presets ? presetsFor(provider.kind) : undefined;
    const { baseURL } = provider;
    if (
      presets === undefined ||
      !provider.keyed ||
      baseURL === null ||
      !presets.keySet(provider.id)
    ) {
      results.push({ ...named, outcome: 'skipped' });
      continue;
    }
    try {
      const written = await syncPreset(
        presets,
        { id: provider.id, keyed: provider.keyed, baseURL },
        preset,
      );
      if (written === null) {
        results.push({ ...named, outcome: 'unchanged' });
        continue;
      }
      log.info(
        `  presets: '${preset.slug}' written to provider '${provider.id}' (version ${written.versionId})`,
      );
      results.push({ ...named, outcome: 'written', versionId: written.versionId });
    } catch (error) {
      const message = errorMessage(error);
      log.warn(`  presets: '${preset.slug}' on provider '${provider.id}' not synced: ${message}`);
      results.push({ ...named, outcome: 'failed', error: message });
    }
  }
  return results;
}
