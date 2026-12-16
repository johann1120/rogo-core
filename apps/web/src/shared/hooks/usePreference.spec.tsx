// @vitest-environment jsdom
import { DEFAULT_PREFERENCES, type PersonPreference } from '@rogo/api-schemas';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserApiProvider } from '../lib/browserApi';
import { preferenceCacheKey, usePreference } from './usePreference';

const API = { apiUrl: 'http://api.test', accessToken: 'secret-token', personSub: 'auth0|ada' };
const TREE = DEFAULT_PREFERENCES['product.tree'];
const FILTERS = DEFAULT_PREFERENCES['delivery.filters'];
function Wrapper({ children }: { readonly children: ReactNode }) {
  return <BrowserApiProvider {...API}>{children}</BrowserApiProvider>;
}
function Anonymous({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider apiUrl={API.apiUrl} accessToken={API.accessToken}>
      {children}
    </BrowserApiProvider>
  );
}
function OtherPerson({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider {...API} personSub="auth0|other">
      {children}
    </BrowserApiProvider>
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tree = (search: string, version = 1): PersonPreference<'product.tree'> => ({
  key: 'product.tree',
  value: { ...TREE, search },
  version,
  updatedAt: '2026-11-11T10:00:00.000Z',
});
const reply = (data: unknown) => Response.json({ data });
function cache(value: PersonPreference<'product.tree'>, person = API.personSub) {
  const key = preferenceCacheKey({ ...API, personSub: person }, 'product.tree');
  if (key === null) throw new Error('No person cache');
  localStorage.setItem(key, JSON.stringify(value));
}
function body(init?: RequestInit): {
  value: Record<string, unknown>;
  opId: string;
  baseVersion: number;
} {
  if (typeof init?.body !== 'string') throw new Error('No request body');
  return JSON.parse(init.body) as {
    value: Record<string, unknown>;
    opId: string;
    baseVersion: number;
  };
}
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('usePreference', () => {
  it('renders the person cache immediately, then takes the server value as truth', async () => {
    cache(tree('Cached', 4));
    const get = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => get.promise),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    expect(result.current.value.search).toBe('Cached');
    expect(result.current.loading).toBe(true);
    await act(async () => {
      get.resolve(reply(tree('Server', 2)));
      await get.promise;
    });
    expect(result.current.value.search).toBe('Server');
    expect(result.current.loading).toBe(false);
  });
  it('keeps the cached value offline and reports the failed read', async () => {
    cache(tree('Offline cache'));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('Offline'))),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.value.search).toBe('Offline cache');
    expect(result.current.error).toBe('Offline');
  });
  it('does not let a late GET overwrite a newer local edit and saved answer', async () => {
    const get = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: RequestInit) =>
        init?.method === 'PUT'
          ? Promise.resolve(reply(tree(String(body(init).value['search']), 1)))
          : get.promise,
      ),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    act(() => {
      result.current.setValue({ ...TREE, search: 'My edit' });
    });
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    await act(async () => {
      get.resolve(reply(tree('Older server value', 0)));
      await get.promise;
    });
    expect(result.current.value.search).toBe('My edit');
    expect(result.current.error).toBeNull();
  });
  it('serializes queued writes and persists the last setting over the returned version', async () => {
    const first = deferred<Response>();
    const writes: ReturnType<typeof body>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: RequestInit) => {
        if (init?.method !== 'PUT') return Promise.resolve(reply(tree('', 0)));
        writes.push(body(init));
        return writes.length === 1
          ? first.promise
          : Promise.resolve(reply(tree(String(body(init).value['search']), 2)));
      }),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    act(() => {
      result.current.setValue({ ...TREE, search: 'First' });
    });
    act(() => {
      result.current.setValue({ ...TREE, search: 'Second' });
      result.current.setValue({ ...TREE, search: 'Latest' });
    });
    expect(writes).toHaveLength(1);
    expect(result.current.value.search).toBe('Latest');
    await act(async () => {
      first.resolve(reply(tree('First', 1)));
      await first.promise;
    });
    await waitFor(() => {
      expect(writes).toHaveLength(2);
    });
    expect(writes[1]).toMatchObject({ value: { search: 'Latest' }, baseVersion: 1 });
    expect(writes[0]?.opId).not.toBe(writes[1]?.opId);
    expect(result.current.value.search).toBe('Latest');
  });
  it('preserves monotonic seen marks from the server, cache and queued changes', async () => {
    const key = preferenceCacheKey(API, 'product.seen');
    if (key === null) throw new Error('No cache');
    localStorage.setItem(
      key,
      JSON.stringify({
        key: 'product.seen',
        value: { 'feature:a': '2026-11-11T10:00:00.100Z' },
        version: 1,
        updatedAt: null,
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: RequestInit) => {
        const value =
          init?.method === 'PUT' ? body(init).value : { 'feature:b': '2026-11-12T10:00:00Z' };
        return Promise.resolve(reply({ key: 'product.seen', value, version: 2, updatedAt: null }));
      }),
    );
    const { result } = renderHook(() => usePreference('product.seen'), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    act(() => {
      result.current.setValue({
        'feature:a': '2026-11-11T10:00:00Z',
        'idea:c': '2026-11-13T10:00:00Z',
      });
    });
    await waitFor(() => {
      expect(result.current.error).toBeNull();
    });
    expect(result.current.value).toEqual({
      'feature:a': '2026-11-11T10:00:00.100Z',
      'feature:b': '2026-11-12T10:00:00Z',
      'idea:c': '2026-11-13T10:00:00Z',
    });
  });
  it('keeps failed writes locally and sends the full latest value on the next change', async () => {
    const writes: ReturnType<typeof body>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: RequestInit) => {
        if (init?.method !== 'PUT') return Promise.resolve(reply(tree('', 0)));
        writes.push(body(init));
        return Promise.resolve(
          writes.length === 1
            ? Response.json({ error: { code: 'OFFLINE', message: 'Save failed' } }, { status: 503 })
            : reply({ key: 'product.tree', value: body(init).value, version: 2, updatedAt: null }),
        );
      }),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    act(() => {
      result.current.setValue({ ...TREE, search: 'Kept locally' });
    });
    await waitFor(() => {
      expect(result.current.error).toBe('Save failed');
    });
    expect(result.current.value.search).toBe('Kept locally');
    act(() => {
      result.current.setValue((current) => ({ ...current, showArchived: true }));
    });
    await waitFor(() => {
      expect(result.current.error).toBeNull();
    });
    expect(writes[1]).toMatchObject({ value: { search: 'Kept locally', showArchived: true } });
  });
  it('survives localStorage read and write exceptions', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('No storage');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Quota');
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: RequestInit) =>
        Promise.resolve(
          reply(tree(init?.method === 'PUT' ? String(body(init).value['search']) : 'Server', 1)),
        ),
      ),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.value.search).toBe('Server');
    });
    act(() => {
      result.current.setValue({ ...TREE, search: 'Still saved' });
    });
    await waitFor(() => {
      expect(result.current.error).toBeNull();
    });
    expect(result.current.value.search).toBe('Still saved');
  });
  it('ignores malformed cached values and uses validated defaults', async () => {
    const key = preferenceCacheKey(API, 'product.tree');
    if (key === null) throw new Error('No cache');
    localStorage.setItem(key, '{broken');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('Offline'))),
    );
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    expect(result.current.value).toEqual(TREE);
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
  });
  it('uses no cache when the provider has no stable person identity', async () => {
    cache(tree('Another person cache'));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('Offline'))),
    );
    const before = localStorage.length;
    const { result } = renderHook(() => usePreference('product.tree'), { wrapper: Anonymous });
    expect(result.current.value).toEqual(TREE);
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(localStorage.length).toBe(before);
    expect(preferenceCacheKey({ apiUrl: API.apiUrl }, 'product.tree')).toBeNull();
  });
  it('isolates caches by person and never stores the bearer token in a key', async () => {
    cache(tree('Ada'));
    cache(tree('Other'), 'auth0|other');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('Offline'))),
    );
    const ada = renderHook(() => usePreference('product.tree'), { wrapper: Wrapper });
    expect(ada.result.current.value.search).toBe('Ada');
    await waitFor(() => {
      expect(ada.result.current.loading).toBe(false);
    });
    ada.unmount();
    const other = renderHook(() => usePreference('product.tree'), { wrapper: OtherPerson });
    expect(other.result.current.value.search).toBe('Other');
    await waitFor(() => {
      expect(other.result.current.loading).toBe(false);
    });
    for (let i = 0; i < localStorage.length; i += 1)
      expect(localStorage.key(i)).not.toContain(API.accessToken);
  });
  it('does not let the previous preference key’s read update a newly selected preference', async () => {
    const older = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: unknown) =>
        String(url).includes('delivery.filters')
          ? older.promise
          : Promise.resolve(reply(tree('Current tree', 1))),
      ),
    );
    const hook = renderHook((key: 'delivery.filters' | 'product.tree') => usePreference(key), {
      wrapper: Wrapper,
      initialProps: 'delivery.filters',
    });
    expect(hook.result.current.value.search).toBe(FILTERS.search);
    hook.rerender('product.tree');
    await waitFor(() => {
      expect(hook.result.current.value.search).toBe('Current tree');
    });
    await act(async () => {
      older.resolve(
        reply({
          key: 'delivery.filters',
          value: { ...FILTERS, search: 'Old filters' },
          version: 1,
          updatedAt: null,
        }),
      );
      await older.promise;
    });
    expect(hook.result.current.value.search).toBe('Current tree');
  });
});
