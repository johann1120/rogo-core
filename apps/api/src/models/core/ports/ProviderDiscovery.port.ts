import type { DiscoveredModel } from '@rogo/api-schemas';

import type { ErrorClass } from '../domain/providers/errors.js';
import type { ProviderRecord } from '../domain/providers/provider.js';

// What this box can learn about a provider beyond its row
// (_plans/llm-provider-design/design.md, D2, D3): whether the box holds its
// credential, and which models the provider says it serves ("fetch models").
// The credential's value never leaves the implementation: it goes only to the
// provider's own URL, and is never returned, logged or put in an error.

// A provider that can be asked: one with a URL on this box. Its kind and wire
// say how (plan 6): an Anthropic Messages URL is the host root, and Ollama
// answers on its own API beside the OpenAI-compatible one.
export type DiscoveryTarget = Pick<ProviderRecord, 'id' | 'keyed' | 'kind' | 'wire'> & {
  readonly baseURL: string;
};

// The provider could not be asked, or did not answer with a model list. The
// message names the URL, and what came back when something did; the class says
// which kind of failure it was (D10): no connection, no answer in time, or the
// answer's status.
export class ProviderUnreachableError extends Error {
  constructor(
    readonly url: string,
    message: string,
    readonly errorClass: ErrorClass = 'unreachable',
  ) {
    super(message);
    this.name = 'ProviderUnreachableError';
  }
}

export interface IProviderDiscovery {
  // Whether this process's env holds a non-empty `ROGO_PROVIDER_<ID>_KEY`.
  keySet(providerId: string): boolean;
  // Every model the provider lists, in its own order; the caller searches.
  // Throws `ProviderUnreachableError`.
  models(provider: DiscoveryTarget): Promise<DiscoveredModel[]>;
  // Whether the provider answers (D11): its kind's own health call where it
  // has one (Ollama's `/api/version`), else its model list. Throws
  // `ProviderUnreachableError`.
  answers(provider: DiscoveryTarget): Promise<void>;
}

let _impl: IProviderDiscovery | undefined;

export function registerProviderDiscovery(impl: IProviderDiscovery): void {
  _impl = impl;
}

export function getProviderDiscovery(): IProviderDiscovery {
  if (!_impl) {
    throw new Error('IProviderDiscovery not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetProviderDiscovery(): void {
  _impl = undefined;
}
