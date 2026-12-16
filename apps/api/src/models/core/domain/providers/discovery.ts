// "Fetch models" (_plans/llm-provider-design/design.md, D3): what a provider
// says it serves, searched. OpenRouter lists hundreds of models, so the form is
// handed a search result, never the whole list.

import type { DiscoveredModel } from '@rogo/api-schemas';

export const DISCOVERY_LIMIT = 50;

// The models whose served name or display name holds the query, ignoring case,
// in the provider's own order, at most `limit`. No query: the first `limit`.
export function searchModels(
  models: readonly DiscoveredModel[],
  query: string | undefined,
  limit = DISCOVERY_LIMIT,
): DiscoveredModel[] {
  const needle = (query ?? '').trim().toLowerCase();
  const matches =
    needle === ''
      ? models
      : models.filter(
          (model) =>
            model.servedName.toLowerCase().includes(needle) ||
            (model.name ?? '').toLowerCase().includes(needle),
        );
  return matches.slice(0, limit);
}
