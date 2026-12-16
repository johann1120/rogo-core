// Whether a provider can take a run on THIS box before anything asks it
// (_plans/llm-provider-design/design.md, D11, D14): the `providers` readiness
// check and `pnpm provider:check` both start here, so the two say the same
// thing about the same row.
//
// Pure: whether the box holds the key is handed in, never read here.

import { type ProviderRecord, providerKeyEnv } from './provider.js';

// Why a provider is not asked. In the order they are checked: a disabled
// provider runs nothing, so its URL and key do not matter; a provider with no
// URL here cannot be reached, so neither does its key.
export type ProviderNotReady = 'disabled' | 'no_url' | 'no_key';

export type ProviderStanding =
  | { readonly ready: true; readonly baseURL: string }
  | { readonly ready: false; readonly why: ProviderNotReady; readonly says: string };

// A keyed provider whose key is missing is not probed: a model list asked for
// without the credential says nothing about whether a run can authenticate.
export function providerStanding(provider: ProviderRecord, keySet: boolean): ProviderStanding {
  if (provider.disabled) {
    return { ready: false, why: 'disabled', says: 'disabled — enable it on the Providers page' };
  }
  if (provider.baseURL === null) {
    return {
      ready: false,
      why: 'no_url',
      says: 'no URL on this box — set it on the Providers page',
    };
  }
  if (provider.keyed && !keySet) {
    return {
      ready: false,
      why: 'no_key',
      says: `keyed, but ${providerKeyEnv(provider.id)} is not set on this box`,
    };
  }
  return { ready: true, baseURL: provider.baseURL };
}

// The env `ROGO_PROVIDER_<ID>_URL`s no provider row has (D14): rows come from
// the seed and the UI only, so such a URL is read by nothing. Named, so it is
// either given a row or taken out of the env file instead of forgotten.
export function unusedEnvUrls(
  envUrls: ReadonlyMap<string, string>,
  providers: readonly Pick<ProviderRecord, 'id'>[],
): string[] {
  const rows = new Set(providers.map((p) => p.id));
  return [...envUrls.keys()].filter((id) => !rows.has(id)).toSorted((a, b) => a.localeCompare(b));
}

export function unusedEnvUrlNote(id: string): string {
  return `ROGO_PROVIDER_${id.toUpperCase()}_URL is unused: no provider row has id '${id}'`;
}
