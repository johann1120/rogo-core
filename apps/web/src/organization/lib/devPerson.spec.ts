// The dev person's token (_plans/mvp-rework/12-authorize-by-permissions.md, A1): the
// `rogo.devPerson` cookie becomes `bypass:<sub>`, the one value REST, SSR and the socket carry;
// no cookie, a malformed one or a machine subject is the fixed dev person's plain `bypass`.

import { afterEach, describe, expect, it, vi } from 'vitest';

const { cookieValue } = vi.hoisted(() => ({
  cookieValue: { current: undefined as string | undefined },
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === 'rogo.devPerson' && cookieValue.current !== undefined
          ? { value: cookieValue.current }
          : undefined,
    }),
}));

import { bypassTokenOf, devBypass } from './devPerson';

afterEach(() => {
  cookieValue.current = undefined;
});

describe('bypassTokenOf', () => {
  it('names the dev person', () => {
    expect(bypassTokenOf('dev-viewer')).toBe('bypass:dev-viewer');
    expect(bypassTokenOf('auth0|abc')).toBe('bypass:auth0|abc');
  });

  it('falls back to plain bypass', () => {
    expect(bypassTokenOf()).toBe('bypass');
    expect(bypassTokenOf('')).toBe('bypass');
    expect(bypassTokenOf('two words')).toBe('bypass');
    expect(bypassTokenOf('retro-bot@clients')).toBe('bypass');
  });
});

describe('devBypass', () => {
  it('reads the request’s cookie', async () => {
    cookieValue.current = 'dev-eng';
    await expect(devBypass()).resolves.toEqual({ token: 'bypass:dev-eng', person: 'dev-eng' });
  });

  it('is the fixed dev person with no cookie', async () => {
    await expect(devBypass()).resolves.toEqual({ token: 'bypass', person: null });
  });
});
