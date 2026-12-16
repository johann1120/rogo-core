// Each provider kind's preset API, by kind (_plans/llm-provider-design/design.md,
// D8, R22): one module per kind whose declaration says it has presets
// (`core/domain/providers/kinds.ts`). The composition root registers these, and
// the seed builds its own for the boot's preset sync.

import type { ProviderKind } from '../../core/domain/providers/provider.js';
import type { IProviderPresets } from '../../core/ports/ProviderPresets.port.js';

import { OpenRouterPresets, type OpenRouterPresetsOptions } from './openrouter/presets.js';

export function providerPresetsByKind(
  options: OpenRouterPresetsOptions,
): ReadonlyMap<ProviderKind, IProviderPresets> {
  return new Map<ProviderKind, IProviderPresets>([['openrouter', new OpenRouterPresets(options)]]);
}
