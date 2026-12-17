import { describe, expect, it } from 'vitest';
import { createSiteApi, SiteApiError, sitePath } from '../src/index.js';

const me = {
  person: { id: 'p1', name: 'Ada' },
  site: { name: 'Acme', link: 'https://acme.example.com' },
  places: [],
  otherSites: [],
  lastPlace: null,
};

function api(reply: () => Response | Promise<Response>, seen: Request[] = []) {
  return createSiteApi({
    baseUrl: 'https://core.internal:4503',
    headers: () => ({ 'cf-access-jwt-assertion': 'token' }),
    fetch: async (input, init) => {
      seen.push(new Request(input, init));
      return reply();
    },
  });
}

describe('the site API client', () => {
  it('sends file bytes and reads the attachment name, type, bytes and refusals', async () => {
    const seen: Request[] = [];
    const data = new Uint8Array([0, 128, 255]);
    const file = {
      id: 'f',
      name: 'a +é.png',
      contentType: 'image/png',
      bytes: 3,
      createdAt: 'now',
    };
    const client = api(() => Response.json({ data: file }), seen);
    const params = { productId: 'p', id: 'r' };
    expect(
      await client.upload({
        params,
        query: { name: file.name, contentType: file.contentType },
        data,
      }),
    ).toEqual(file);
    const [sent] = seen;
    if (!sent) throw new Error('Expected an upload');
    expect(sent.headers.get('content-type')).toBe('application/octet-stream');
    expect(new URL(sent.url).searchParams.get('name')).toBe(file.name);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(data);
    const download = api(
      () =>
        new Response(data, {
          headers: {
            'content-type': file.contentType,
            'content-disposition': "attachment; filename*=UTF-8''a%20%2B%C3%A9.png",
          },
        }),
    );
    expect(await download.download({ params })).toEqual({
      name: file.name,
      contentType: file.contentType,
      data,
    });
    const denied = api(() =>
      Response.json({ error: { code: 'NOT_ALLOWED', message: 'Denied' } }, { status: 403 }),
    );
    await expect(denied.download({ params })).rejects.toBeInstanceOf(SiteApiError);
    await expect(
      denied.upload({ params, query: { name: file.name, contentType: file.contentType }, data }),
    ).rejects.toMatchObject({ code: 'NOT_ALLOWED' });
  });
  it('sends a file to the conversation of the place and reads its answer', async () => {
    const seen: Request[] = [];
    const data = new Uint8Array([1, 2]);
    const file = {
      id: 'f',
      name: 'notes.md',
      contentType: 'text/markdown',
      bytes: 2,
      createdAt: 'now',
    };
    const client = api(() => Response.json({ data: file }, { status: 201 }), seen);
    const query = { name: file.name, contentType: file.contentType };
    expect(await client.uploadToConversation({ params: { productId: 'p' }, query, data })).toEqual(
      file,
    );
    const [sent] = seen;
    if (!sent) throw new Error('Expected an upload');
    expect(new URL(sent.url).pathname).toBe('/site/v1/products/p/conversation/files');
    expect(sent.method).toBe('POST');
    expect(sent.headers.get('content-type')).toBe('application/octet-stream');
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(data);
    const refused = api(() =>
      Response.json({ error: { code: 'INVALID', message: 'Too large.' } }, { status: 400 }),
    );
    await expect(
      refused.uploadToConversation({ params: { productId: 'p' }, query, data }),
    ).rejects.toMatchObject({ code: 'INVALID', status: 400 });
  });

  it('calls a route with the person’s token and parses the answer, unknown fields included', async () => {
    const seen: Request[] = [];
    const client = api(() => Response.json({ data: { ...me, later: 'field' }, extra: 1 }), seen);
    expect(await client.me()).toEqual(me);
    expect(seen[0]?.url).toBe('https://core.internal:4503/site/v1/me');
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.headers.get('cf-access-jwt-assertion')).toBe('token');
  });

  it('turns the error shape into one error with its code and correlation id', async () => {
    const client = api(() =>
      Response.json(
        {
          error: { code: 'LIMIT_REACHED', message: 'Later.', retryAt: '2026-12-17T00:00:00.000Z' },
        },
        { status: 429, headers: { 'x-correlation-id': 'corr_1' } },
      ),
    );
    const error = await client.me().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SiteApiError);
    expect(error).toMatchObject({
      code: 'LIMIT_REACHED',
      message: 'Later.',
      status: 429,
      correlationId: 'corr_1',
      retryAt: '2026-12-17T00:00:00.000Z',
    });
  });

  it('answers unavailable for an answer it cannot read and a call that never arrives', async () => {
    for (const reply of [
      () => new Response('<html>', { status: 502 }),
      () => Response.json({ data: { person: 1 } }),
      () => Response.json({ error: { code: 'SOMETHING_NEW', message: 'x' } }, { status: 400 }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      await expect(api(reply).me()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    }
  });

  it('builds a path from its values and leaves out an unset query value', () => {
    const route = { method: 'GET', path: '/products/:productId/requests', reply: null } as const;
    expect(
      sitePath(route, { params: { productId: 'a/b' }, query: { project: 'p 1', done: undefined } }),
    ).toBe('/site/v1/products/a%2Fb/requests?project=p+1');
    expect(() => sitePath(route)).toThrow('Missing path value productId');
  });
});

describe('an event type the client does not know', () => {
  it('is skipped in a page of place events and of conversation events, the rest kept', async () => {
    const page = {
      data: {
        events: [
          { type: 'request.created', id: 'r1' },
          { type: 'later.kind', id: 'x' },
        ],
        cursor: 'c2',
        reread: false,
      },
    };
    const place = await api(() => Response.json(page)).call('events', {
      params: { productId: 'p1' },
    });
    expect(place.data.events).toEqual([{ type: 'request.created', id: 'r1' }]);
    expect(place.data.cursor).toBe('c2');
    const talk = await api(() =>
      Response.json({
        data: {
          events: [
            { seq: 1, at: '2026-12-15T10:00:00.000Z', type: 'later.kind' },
            { seq: 2, at: '2026-12-15T10:00:01.000Z', type: 'state', state: 'thinking' },
          ],
          cursor: 2,
          more: false,
          state: 'thinking',
        },
      }),
    ).call('conversationEvents', { params: { productId: 'p1', id: 'c1' } });
    expect(talk.data.events.map((event) => event.seq)).toEqual([2]);
  });
});
