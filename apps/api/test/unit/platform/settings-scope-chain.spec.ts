// A setting's scope chain (_plans/settings-registry/settings-registry.md, 1.2): the assignments'
// chain with client and change request dropped, so a repository reaches its customer through
// project and product; null when the scope does not exist.

import { describe, expect, it, vi } from 'vitest';

import { GLOBAL_SCOPE } from '../../../src/platform/core/domain/settings/setting.js';
import {
  type ChainForScope,
  settingScopeChain,
} from '../../../src/platform/core/settings/scope-chain.js';

const CLIENT_ID = '00000000-0000-4000-8000-000000000000';
const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const REPOSITORY_ID = '22222222-2222-4222-8222-222222222222';

const chainForScope = vi.fn<ChainForScope>((level, id) => {
  switch (level) {
    case 'global': {
      return Promise.resolve([{ scopeLevel: 'global', scopeId: null }]);
    }
    case 'customer': {
      return Promise.resolve(
        id === CUSTOMER_ID
          ? [
              { scopeLevel: 'customer', scopeId: CUSTOMER_ID },
              { scopeLevel: 'client', scopeId: CLIENT_ID },
              { scopeLevel: 'global', scopeId: null },
            ]
          : null,
      );
    }
    case 'repository': {
      return Promise.resolve(
        id === REPOSITORY_ID
          ? [
              { scopeLevel: 'repository', scopeId: REPOSITORY_ID },
              { scopeLevel: 'customer', scopeId: CUSTOMER_ID },
              { scopeLevel: 'client', scopeId: CLIENT_ID },
              { scopeLevel: 'global', scopeId: null },
            ]
          : null,
      );
    }
    default: {
      return Promise.resolve(null);
    }
  }
});

describe('settingScopeChain', () => {
  const chainOf = settingScopeChain(chainForScope);

  it('is [global] at global', async () => {
    expect(await chainOf(GLOBAL_SCOPE)).toEqual([GLOBAL_SCOPE]);
  });

  it('drops the client between a customer and global', async () => {
    expect(await chainOf({ level: 'customer', id: CUSTOMER_ID })).toEqual([
      { level: 'customer', id: CUSTOMER_ID },
      GLOBAL_SCOPE,
    ]);
  });

  it('reaches a repository’s customer, without its client', async () => {
    expect(await chainOf({ level: 'repository', id: REPOSITORY_ID })).toEqual([
      { level: 'repository', id: REPOSITORY_ID },
      { level: 'customer', id: CUSTOMER_ID },
      GLOBAL_SCOPE,
    ]);
    expect(chainForScope).toHaveBeenCalledWith('repository', REPOSITORY_ID);
  });

  it('drops a change request entry', async () => {
    const withCr = settingScopeChain(() =>
      Promise.resolve([
        { scopeLevel: 'change_request', scopeId: 'cr-1' },
        { scopeLevel: 'repository', scopeId: REPOSITORY_ID },
        { scopeLevel: 'global', scopeId: null },
      ]),
    );
    expect(await withCr({ level: 'repository', id: REPOSITORY_ID })).toEqual([
      { level: 'repository', id: REPOSITORY_ID },
      GLOBAL_SCOPE,
    ]);
  });

  it('is null for a scope that does not exist', async () => {
    expect(await chainOf({ level: 'customer', id: REPOSITORY_ID })).toBeNull();
    expect(await chainOf({ level: 'repository', id: CUSTOMER_ID })).toBeNull();
  });
});
