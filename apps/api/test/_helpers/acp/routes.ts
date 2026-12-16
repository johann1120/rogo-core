// A route source for the ACP runner and session under test
// (`AcpHeadlessConfig.routes`, `AcpSessionConfig.routes`). Every model routes
// through the one provider named, at a fixture URL, the served name being the
// model after its first slash (the whole id when it has none) — what a
// fake launch profile's old `provider: () => '<id>'` used to say.

import { EFFORT_RUNGS } from '@rogo/api-schemas';

import type { ModelRoute } from '../../../src/models/core/domain/providers/route.js';
import type { IProviderRegistry } from '../../../src/models/core/ports/ProviderRegistry.port.js';

export function routeThrough(providerId: string, model: string): ModelRoute {
  const cut = model.indexOf('/');
  return {
    providerId,
    kind: 'openai_compatible',
    baseURL: `https://${providerId}.fixture/v1`,
    wire: 'chat_completions',
    reasoning: 'reasoning_effort',
    levels: EFFORT_RUNGS,
    headers: {},
    body: {},
    keyed: false,
    keyEnv: `ROGO_PROVIDER_${providerId.toUpperCase()}_KEY`,
    servedName: cut > 0 ? model.slice(cut + 1) : model,
    entry: null,
  };
}

export function routesThrough(providerId: string): Pick<IProviderRegistry, 'route' | 'entryById'> {
  return {
    route: (model) => Promise.resolve(routeThrough(providerId, model)),
    entryById: () => Promise.resolve(null),
  };
}
