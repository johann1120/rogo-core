// The next-actions client (_plans/next-actions.md 2.1): reads a subject's offers by type and id,
// sends an act on the offer's own version with its input, and reads a refusal as an answer.

import type { ActResult, CommandOffer } from '@rogo/api-schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { actOn, fetchOffers, primaryOf } from './nextActionsClient';

const api = { apiUrl: 'https://api', accessToken: 't' };
const offer: CommandOffer = {
  subject: { type: 'park', id: 'cr-21', version: 'v1' },
  kind: 'override',
  mode: 'command',
  label: 'Override',
  meaning: 'Accepts the review.',
  consequence: { keeps: 'Keeps the branch.', drops: null },
  primary: false,
};

function answering(data: unknown) {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(Response.json({ data })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('nextActionsClient', () => {
  it('reads the offers of a subject by type and id', async () => {
    const fetchMock = answering({ subject: null, offers: [] });
    expect(await fetchOffers(api, { type: 'park', id: 'cr-21' })).toEqual({
      subject: null,
      offers: [],
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api/api/next-actions?type=park&id=cr-21');
  });

  it('sends an act on the offered version with its input, and reads a refusal as an answer', async () => {
    const refused: ActResult = { status: 'refused', code: 'stale', reason: 'Moved.', offers: [] };
    const fetchMock = answering(refused);
    expect(await actOn(api, offer, { reason: 'wrong' })).toEqual(refused);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api/api/next-actions/act');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      subject: offer.subject,
      kind: 'override',
      args: { reason: 'wrong' },
    });
  });

  it('propagates a failed act response with its message, status, code and details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: 'INTERNAL_ERROR',
                message: 'Internal server error',
                details: { retriable: true },
              },
            },
            { status: 500 },
          ),
        ),
      ),
    );
    await expect(actOn(api, offer)).rejects.toMatchObject({
      name: 'BrowserApiError',
      message: 'Internal server error',
      status: 500,
      code: 'INTERNAL_ERROR',
      details: { retriable: true },
    });
  });

  it.each([
    null,
    { error: null },
    { error: { message: '' } },
    { error: { message: '   ' } },
    { error: { message: 42 } },
  ])('keeps an HTTP failure visible when its error body is unusable (%j)', async (body) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json(body, { status: 500 }))),
    );
    await expect(actOn(api, offer)).rejects.toMatchObject({
      name: 'BrowserApiError',
      message: 'Request failed (500)',
      status: 500,
    });
  });

  it('keeps a non-JSON proxy failure visible without exposing its response body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response('<html>upstream unavailable</html>', { status: 502 })),
      ),
    );
    await expect(actOn(api, offer)).rejects.toMatchObject({
      name: 'BrowserApiError',
      message: 'Request failed (502)',
      status: 502,
      code: 'HTTP_ERROR',
    });
  });

  it('names the primary offer, or none', () => {
    expect(primaryOf([offer])).toBeNull();
    expect(primaryOf([{ ...offer, primary: true }])?.kind).toBe('override');
  });
});
