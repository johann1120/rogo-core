// The Subscriptions page's calls (subscription-fallback D11): a settings change patches only
// what it is given; clearing a cooldown and reading the usage post to the subscription's own
// path; a refusal comes back as what the api said, with its status.

import type { Subscription } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiError } from '../../shared/lib/browserApi';
import { changeSubscription, clearCooldown, refreshUsage } from './subscriptionsClient';

const API = { apiUrl: 'https://api.test', accessToken: 'tok' };

const CODEX: Subscription = {
  harness: 'codex',
  displayName: 'Codex',
  concurrencyNote: null,
  loggedIn: true,
  enabled: true,
  maxConcurrent: 1,
  minPercentLeft: 10,
  maxAnalysis: 1,
  maxQuestions: 4,
  planPriceUsdMonthly: null,
  cooldown: null,
  usage: null,
  leases: [],
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function call(index = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return { url, init };
}

describe('changeSubscription', () => {
  it('patches only what it is given, and returns the subscription', async () => {
    fetchMock.mockResolvedValue(Response.json({ data: { ...CODEX, minPercentLeft: 20 } }));
    await expect(changeSubscription(API, 'codex', { minPercentLeft: 20 })).resolves.toMatchObject({
      minPercentLeft: 20,
    });
    const { url, init } = call();
    expect(url).toBe('https://api.test/api/subscriptions/codex');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ minPercentLeft: 20 });
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok');
  });
});

describe('clearCooldown', () => {
  it('posts to the subscription’s clear-cooldown', async () => {
    fetchMock.mockResolvedValue(Response.json({ data: CODEX }));
    await expect(clearCooldown(API, 'codex')).resolves.toEqual(CODEX);
    const { url, init } = call();
    expect(url).toBe('https://api.test/api/subscriptions/codex/clear-cooldown');
    expect(init.method).toBe('POST');
  });

  it('throws what the api said when the box still has no login', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 'CONFLICT', message: 'Codex has no login in this environment yet' } },
        { status: 409 },
      ),
    );
    const refused = clearCooldown(API, 'codex');
    await expect(refused).rejects.toBeInstanceOf(BrowserApiError);
    await expect(refused).rejects.toMatchObject({
      status: 409,
      message: 'Codex has no login in this environment yet',
    });
  });
});

describe('refreshUsage', () => {
  it('posts to the subscription’s refresh-usage', async () => {
    fetchMock.mockResolvedValue(Response.json({ data: CODEX }));
    await refreshUsage(API, 'codex');
    const { url, init } = call();
    expect(url).toBe('https://api.test/api/subscriptions/codex/refresh-usage');
    expect(init.method).toBe('POST');
  });

  it('throws the 502 when the vendor did not answer', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 'USAGE_NOT_READ', message: 'Codex did not report its usage' } },
        { status: 502 },
      ),
    );
    await expect(refreshUsage(API, 'codex')).rejects.toMatchObject({
      status: 502,
      code: 'USAGE_NOT_READ',
    });
  });
});
