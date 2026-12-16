// The preset version a run starts under (_plans/llm-provider-design/design.md,
// D8; implementation plan 3.3). A provider runs a preset's designated version
// and cannot be asked for another, so a save reaches runs already going; what
// the run records is the version that was designated when it began.
//
// Read through the kind's preset API (`IProviderPresets.designated`) and kept
// for 30 s, as the registry keeps its rows, so a burst of runs on one preset
// asks the provider once. Only an answer is kept: a failed read is asked again
// by the next run. Null for a route whose entry is no preset, or a provider
// this box holds no key for.

import type { ProviderKind } from '../../core/domain/providers/provider.js';
import type { ModelRoute } from '../../core/domain/providers/route.js';
import type { IProviderPresets } from '../../core/ports/ProviderPresets.port.js';

const TTL_MS = 30_000;

export interface PresetVersionsOptions {
  // The kind's preset API, read when a run asks: registered at boot.
  readonly presetsFor: (
    kind: ProviderKind,
  ) => Pick<IProviderPresets, 'designated' | 'keySet'> | undefined;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

export class CachingPresetVersions {
  private readonly kept = new Map<string, { at: number; versionId: string | null }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(private readonly options: PresetVersionsOptions) {
    this.ttlMs = options.ttlMs ?? TTL_MS;
    this.now = options.now ?? Date.now;
  }

  // The designated version id of the route's preset. Throws the preset API's
  // error when the provider could not be asked.
  async of(route: ModelRoute): Promise<string | null> {
    const slug = route.entry?.preset?.slug;
    if (slug === undefined) return null;
    const presets = this.options.presetsFor(route.kind);
    if (presets === undefined || (route.keyed && !presets.keySet(route.providerId))) return null;
    const key = `${route.providerId}/${slug}`;
    const kept = this.kept.get(key);
    if (kept !== undefined && this.now() - kept.at < this.ttlMs) return kept.versionId;
    const designated = await presets.designated(
      { id: route.providerId, keyed: route.keyed, baseURL: route.baseURL },
      slug,
    );
    const versionId = designated?.versionId ?? null;
    this.kept.set(key, { at: this.now(), versionId });
    return versionId;
  }
}
