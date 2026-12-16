import { describe, expect, it } from 'vitest';
import {
  readSiteEvents,
  type SiteEvent,
  type SiteStreamFrame,
  siteStreamLine,
} from '../src/index.js';

const options = (replies: (() => Response)[], seen: string[]) => ({
  baseUrl: 'https://core.internal:4503',
  headers: () => ({ 'cf-access-jwt-assertion': 'token' }),
  fetch: (input: Parameters<typeof fetch>[0]) => {
    seen.push(input instanceof Request ? input.url : String(input));
    const next = replies.shift();
    return Promise.resolve(next ? next() : Response.json({}, { status: 404 }));
  },
});

function stream(frames: SiteStreamFrame[], split = false): () => Response {
  return () => {
    const text = frames.map((frame) => siteStreamLine(frame)).join('');
    const cut = Math.floor(text.length / 2);
    const parts = split ? [text.slice(0, cut), text.slice(cut)] : [text];
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(encoder.encode(part));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
}

async function read(replies: (() => Response)[]) {
  const seen: string[] = [];
  const events: SiteEvent[] = [];
  const cursors: (string | undefined)[] = [];
  let rereads = 0;
  const errors: unknown[] = [];
  await readSiteEvents(options(replies, seen), {
    productId: 'p1',
    signal: new AbortController().signal,
    onHeartbeat: (cursor) => cursors.push(cursor),
    onEvent: (event, cursor) => {
      events.push(event);
      cursors.push(cursor);
    },
    onReread: (cursor) => {
      cursors.push(cursor);
      rereads += 1;
    },
    onError: (error) => errors.push(error),
    wait: () => Promise.resolve(),
  });
  return { seen, events, rereads, errors, cursors };
}

describe('the site event stream reader', () => {
  it('hands over each event, across a frame cut in two', async () => {
    const found = await read([
      stream(
        [
          { kind: 'heartbeat', cursor: 'e.0' },
          { kind: 'event', event: { type: 'request.changed', id: 'r1' }, cursor: 'e.1' },
          { kind: 'event', event: { type: 'areas.changed' }, cursor: 'e.2' },
        ],
        true,
      ),
    ]);
    expect(found.events).toEqual([
      { type: 'request.changed', id: 'r1' },
      { type: 'areas.changed' },
    ]);
    expect(found.cursors).toEqual(['e.0', 'e.1', 'e.2']);
    expect(found.rereads).toBe(0);
  });

  it('reconnects from its last cursor and says re-read when told to', async () => {
    const found = await read([
      stream([{ kind: 'event', event: { type: 'request.created', id: 'r1' }, cursor: 'e.5' }]),
      stream([{ kind: 'reread', cursor: 'f.0' }]),
    ]);
    expect(found.seen[0]).toBe('https://core.internal:4503/site/v1/products/p1/events');
    expect(found.seen[1]).toBe('https://core.internal:4503/site/v1/products/p1/events?after=e.5');
    expect(found.seen[2]).toContain('after=f.0');
    expect(found.cursors).toEqual(['e.5', 'f.0']);
    expect(found.rereads).toBe(1);
  });

  it('stops when the place is gone or the person is signed out, and keeps trying on an outage', async () => {
    const gone = await read([() => Response.json({}, { status: 404 })]);
    expect(gone.seen).toHaveLength(1);
    expect(gone.errors).toHaveLength(1);
    const outage = await read([
      () => Response.json({}, { status: 503 }),
      () => Response.json({}, { status: 401 }),
    ]);
    expect(outage.seen).toHaveLength(2);
  });

  it('skips a frame it does not know', async () => {
    const found = await read([
      () =>
        new Response('data: {"kind":"later","cursor":"e.1"}\n\ndata: nope\n\n: note\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
    ]);
    expect(found.events).toEqual([]);
  });
});
