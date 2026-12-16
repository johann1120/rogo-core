// The Providers page's model-rate calls (CR-14): a save PUTs the complete body, a clear DELETEs
// with the id in an encoded query (it may hold slashes), a re-read GETs the list; each reply is
// parsed by the shared schema, and a refusal comes back as what the api said, with its status.

import type { ModelRateRow } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiError } from '../../shared/lib/browserApi';
import { clearModelRate, readModelRates, saveModelRate } from './modelRatesClient';

const API = { apiUrl: 'https://api.test', accessToken: 'tok' };

const ROW: ModelRateRow = {
  model: 'openrouter/x-ai/grok-4.6',
  unit: 'usd_per_token',
  effective: { prompt: '0.000003', completion: '0.000015', cacheRead: null },
  origin: 'override',
  snapshot: null,
  override: {
    prompt: '0.000003',
    completion: '0.000015',
    cacheRead: null,
    updatedBy: 'tester',
    updatedAt: '2026-11-03T10:00:00.000Z',
  },
  needed: false,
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

describe('saveModelRate', () => {
  it('puts the complete body and returns the parsed row', async () => {
    fetchMock.mockResolvedValue(Response.json({ data: ROW }));
    const body = {
      model: ROW.model,
      prompt: '0.000003',
      completion: '0.000015',
      cacheRead: null,
    };
    await expect(saveModelRate(API, body)).resolves.toEqual(ROW);
    const { url, init } = call();
    expect(url).toBe('https://api.test/api/providers/model-rates');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok');
  });

  it('refuses a reply of the wrong shape', async () => {
    fetchMock.mockResolvedValue(Response.json({ data: { ...ROW, unit: 'usd_per_1m' } }));
    await expect(
      saveModelRate(API, { model: 'm', prompt: '0', completion: '0', cacheRead: null }),
    ).rejects.toThrow();
  });

  it('comes back as the api’s refusal, with its status', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 'INTERNAL', message: 'Internal server error' } },
        { status: 500 },
      ),
    );
    const error = await saveModelRate(API, {
      model: 'm',
      prompt: '0',
      completion: '0',
      cacheRead: null,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BrowserApiError);
    expect((error as BrowserApiError).status).toBe(500);
  });
});

describe('clearModelRate', () => {
  it('deletes with the model id in an encoded query', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: { ...ROW, origin: 'none', override: null, effective: null } }),
    );
    await expect(clearModelRate(API, ROW.model)).resolves.toMatchObject({ origin: 'none' });
    const { url, init } = call();
    expect(url).toBe(
      'https://api.test/api/providers/model-rates?model=openrouter%2Fx-ai%2Fgrok-4.6',
    );
    expect(init.method).toBe('DELETE');
  });
});

describe('readModelRates', () => {
  it('gets the list, parsed', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ data: [ROW], unit: 'usd_per_token', snapshotValid: true }),
    );
    await expect(readModelRates(API)).resolves.toEqual({
      data: [ROW],
      unit: 'usd_per_token',
      snapshotValid: true,
    });
    expect(call().url).toBe('https://api.test/api/providers/model-rates');
  });
});
