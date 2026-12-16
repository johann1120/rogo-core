// The scope chain a setting resolves through (_plans/settings-registry/settings-registry.md, 1.2):
// the assignments' chain (`chainForScope`, core/assignments/resolve-effective-for-scope.ts) with
// its `client` and `change_request` entries dropped, so a repository reaches its customer through
// project and product exactly as assignments do. `chainForScope` is handed in: this file reads no
// port, so it is tested without the org services.

import type { ScopeLevel } from '../../../shared/core/domain/types.js';
import type { SettingScope } from '../domain/settings/setting.js';
import { GLOBAL_SCOPE } from '../domain/settings/setting.js';

// One entry of `chainForScope`'s answer, most specific first.
export interface ScopeChainRef {
  readonly scopeLevel: ScopeLevel;
  readonly scopeId: string | null;
}

export type ChainForScope = (
  scopeLevel: ScopeLevel,
  scopeId: string | null,
) => Promise<readonly ScopeChainRef[] | null>;

export type SettingScopeChain = (at: SettingScope) => Promise<readonly SettingScope[] | null>;

// The settings levels of one chain entry; null for a level settings has no overrides at.
function settingScopeOf(ref: ScopeChainRef): SettingScope | null {
  switch (ref.scopeLevel) {
    case 'global': {
      return GLOBAL_SCOPE;
    }
    case 'customer':
    case 'repository': {
      return ref.scopeId === null ? null : { level: ref.scopeLevel, id: ref.scopeId };
    }
    case 'client':
    case 'change_request': {
      return null;
    }
  }
}

// The chain for a settings scope, most specific first, ending in global; null when the customer or
// repository named does not exist (or its org path is broken, as `chainForScope` answers).
export function settingScopeChain(chainForScope: ChainForScope): SettingScopeChain {
  return async (at) => {
    const refs = await chainForScope(at.level, at.id);
    if (refs === null) return null;
    const chain: SettingScope[] = [];
    for (const ref of refs) {
      const scope = settingScopeOf(ref);
      if (scope !== null) chain.push(scope);
    }
    return chain;
  };
}
