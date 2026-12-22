import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { workItemInputSchema } from '@rogo/api-schemas';
import {
  readSiteEvents,
  type SiteEvent,
  type SiteEvents,
  type SiteStreamFrame,
  siteEventsReplySchema,
  siteStreamFrameSchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getSiteStreams,
  registerSiteStreams,
  SiteStreams,
} from '../../src/platform/features/middleware/site-stream.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { PlaceEventHub } from '../../src/shared/core/place-events/PlaceEventHub.js';
import { registerPlaceEvents } from '../../src/shared/core/ports/PlaceEvents.port.js';
import { getRequestSignals } from '../../src/work-tracking/core/ports/RequestSignals.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { createWorkItem } from '../../src/work-tracking/core/work-items/work-item-service.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const { customerId, clientId, productId, projectId, repositoryId } = TEST_IDS;
const base = (product: string = productId) => `/site/v1/products/${product}`;

async function poll(
  f: SiteFixture,
  headers: Record<string, string>,
  after?: string,
  query = '',
): Promise<SiteEvents> {
  const cursor = after === undefined ? '' : `&after=${encodeURIComponent(after)}`;
  const reply = await request(f.app).get(`${base()}/events?wait=0${cursor}${query}`).set(headers);
  expect(reply.status).toBe(200);
  return siteEventsReplySchema.parse(reply.body).data;
}

async function work(_f: SiteFixture, title: string, project: string = projectId) {
  const made = await createWorkItem(
    workItemInputSchema.parse({
      kind: 'request',
      status: 'todo',
      customerId,
      clientId,
      projectIds: [project],
      title,
      description: `${title} text`,
      functionalAreas: [],
    }),
    person('auth0|operator'),
    EVERYONE,
  );
  return made.id;
}

async function area(f: SiteFixture) {
  const repository = await f.repository(projectId);
  await f.area('Payments', { repositoryId: repository });
}

async function idea(f: SiteFixture, title: string) {
  const reply = await request(f.h.app)
    .post('/api/product/ideas')
    .set(OPERATOR)
    .send({ customerId, opId: randomUUID(), projectId, title });
  if (reply.status !== 201) throw new Error(`idea: ${JSON.stringify(reply.body)}`);
  return (reply.body as { data: { id: string } }).data.id;
}

function urlOf(f: SiteFixture): string {
  return `http://127.0.0.1:${String((f.app.address() as AddressInfo).port)}`;
}

interface Held {
  frames: SiteStreamFrame[];
  ended: Promise<void>;
  until(count: number): Promise<SiteStreamFrame[]>;
  stop(): void;
}

async function hold(
  f: SiteFixture,
  headers: Record<string, string>,
  after?: string,
): Promise<Held> {
  const stopper = new AbortController();
  const cursor = after === undefined ? '' : `?after=${encodeURIComponent(after)}`;
  const reply = await fetch(`${urlOf(f)}${base()}/events${cursor}`, {
    headers,
    signal: stopper.signal,
  });
  expect(reply.status).toBe(200);
  expect(reply.headers.get('content-type')).toContain('text/event-stream');
  if (!reply.body) throw new Error('no body');
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  const frames: SiteStreamFrame[] = [];
  const waiting = new Set<() => void>();
  const ended = (async () => {
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const part of parts)
        frames.push(siteStreamFrameSchema.parse(JSON.parse(part.replace(/^data: /, ''))));
      for (const wake of waiting) wake();
    }
    for (const wake of waiting) wake();
  })().catch((error: unknown) => {
    if (!(error instanceof Error) || error.name !== 'AbortError') throw error;
  });
  return {
    frames,
    ended,
    until: async (count) => {
      while (frames.length < count)
        await new Promise<void>((resolve) => {
          const wake = () => {
            waiting.delete(wake);
            resolve();
          };
          waiting.add(wake);
        });
      return frames;
    },
    stop: () => {
      stopper.abort();
    },
  };
}

const eventsOf = (frames: readonly SiteStreamFrame[]): SiteEvent[] =>
  frames.flatMap((frame) => (frame.kind === 'event' ? [frame.event] : []));

describe('GET /site/v1/products/{id}/events?wait=0', () => {
  it.each([
    'viewer',
    'requester',
    'product_owner',
  ] as const)('gives a %s what changed since a cursor, with no detail', async (role) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const start = await poll(f, ada.headers);
    expect(start).toEqual({ events: [], cursor: start.cursor, reread: false });
    const made = await work(f, 'Export');
    const thought = await idea(f, 'Dark mode');
    await area(f);
    const changeRequestId = randomUUID();
    await getWorkItemStore().link(
      made,
      {
        changeRequestId,
        repositoryId,
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      },
      EVERYONE,
    );
    await getRequestSignals().subject(
      customerId,
      { type: 'change_request', id: changeRequestId },
      false,
      EVERYONE,
    );
    const read = await poll(f, ada.headers, start.cursor);
    expect(read.reread).toBe(false);
    expect(read.events).toEqual([
      { type: 'request.created', id: made },
      { type: 'request.created', id: thought },
      { type: 'areas.changed' },
      { type: 'request.changed', id: made },
    ]);
    expect(await poll(f, ada.headers, read.cursor)).toEqual({
      events: [],
      cursor: read.cursor,
      reread: false,
    });
  });

  it('never returns an event of a place the person may not see', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const grace = await f.person('grace@example.com', 'viewer', {
      kind: 'product',
      id: productId,
    });
    const other = await f.person('olga@example.com', 'viewer', {
      kind: 'customer',
      id: f.other.customerId,
    });
    const otherHeaders = f.as('olga@example.com', {}, f.other.site);
    const start = await poll(f, ada.headers);
    const elsewhere = await request(f.app)
      .get(`${base(f.other.productId)}/events?wait=0`)
      .set(otherHeaders)
      .expect(200);
    const made = await work(f, 'Export');
    const theirs = await work(f, 'Sibling work', f.siblingProjectId);
    await area(f);
    expect((await poll(f, ada.headers, start.cursor)).events).toEqual([
      { type: 'request.created', id: made },
      { type: 'request.created', id: theirs },
      { type: 'areas.changed' },
    ]);
    expect((await poll(f, grace.headers, start.cursor)).events).toEqual([
      { type: 'request.created', id: made },
      { type: 'request.created', id: theirs },
      { type: 'areas.changed' },
    ]);
    expect(
      (await poll(f, ada.headers, start.cursor, `&project=${f.siblingProjectId}`)).events,
    ).toEqual([
      { type: 'request.created', id: made },
      { type: 'request.created', id: theirs },
      { type: 'areas.changed' },
    ]);
    const seen = await request(f.app)
      .get(`${base(f.other.productId)}/events?wait=0&after=${start.cursor}`)
      .set(otherHeaders)
      .expect(200);
    expect(siteEventsReplySchema.parse(seen.body).data.events).toEqual([]);
    expect(siteEventsReplySchema.parse(elsewhere.body).data.events).toEqual([]);
    expect(other.id).not.toBe(ada.id);
    await request(f.app)
      .get(`${base(f.other.productId)}/events?wait=0`)
      .set(ada.headers)
      .expect(404);
    const nobody = await f.person('nobody@example.com');
    await request(f.app).get(`${base()}/events?wait=0`).set(nobody.headers).expect(404);
  });

  it('tells a caller whose cursor is too old, or not one, to re-read', async () => {
    const f = await siteFixture();
    registerPlaceEvents(new PlaceEventHub({ kept: 2 }));
    const ada = await f.person('ada@example.com', 'viewer');
    const start = await poll(f, ada.headers);
    for (const title of ['One', 'Two', 'Three']) await work(f, title);
    const late = await poll(f, ada.headers, start.cursor);
    expect(late).toEqual({ events: [], cursor: late.cursor, reread: true });
    expect((await poll(f, ada.headers, 'not-a-cursor')).reread).toBe(true);
    expect((await poll(f, ada.headers, late.cursor)).reread).toBe(false);
    await request(f.app)
      .get(`${base()}/events?wait=0&after=${'x'.repeat(200)}`)
      .set(ada.headers)
      .expect(400);
  });
});

describe('GET /site/v1/products/{id}/events, held open', () => {
  it('resumes between two missed events even after a disconnect in the same chunk', async () => {
    const f = await siteFixture();
    const { headers } = await f.person('ada@example.com', 'viewer');
    const start = await poll(f, headers);
    const a = await work(f, 'First');
    const mid = await poll(f, headers);
    const b = await work(f, 'Second');
    const end = await poll(f, headers);
    const takeOne = async (after: string) => {
      const stop = new AbortController();
      const frames: SiteStreamFrame[] = [];
      await readSiteEvents(
        { baseUrl: urlOf(f), headers: () => headers },
        {
          productId,
          after,
          signal: stop.signal,
          onHeartbeat(cursor) {
            frames.push({ kind: 'heartbeat', cursor });
          },
          onEvent(event, cursor) {
            frames.push({ kind: 'event', event, cursor });
            stop.abort();
          },
          onReread(cursor) {
            frames.push({ kind: 'reread', cursor: cursor ?? '' });
            stop.abort();
          },
        },
      );
      return frames;
    };
    expect(await takeOne(start.cursor)).toEqual([
      { kind: 'heartbeat', cursor: start.cursor },
      { kind: 'event', cursor: mid.cursor, event: { type: 'request.created', id: a } },
    ]);
    expect(await takeOne(mid.cursor)).toEqual([
      { kind: 'heartbeat', cursor: mid.cursor },
      { kind: 'event', cursor: end.cursor, event: { type: 'request.created', id: b } },
    ]);
    expect(await takeOne('elsewhere.0')).toEqual([{ kind: 'reread', cursor: end.cursor }]);
  });

  it('sends the same events as polling, the missed ones first', async () => {
    const f = await siteFixture();
    registerSiteStreams(new SiteStreams(20));
    const ada = await f.person('ada@example.com', 'viewer');
    const grace = await f.person('grace@example.com', 'viewer', {
      kind: 'product',
      id: productId,
    });
    const start = await poll(f, ada.headers);
    const missed = await work(f, 'Before');
    const held = await hold(f, ada.headers, start.cursor);
    const hers = await hold(f, grace.headers, start.cursor);
    await held.until(2);
    const made = await work(f, 'Export');
    const theirs = await work(f, 'Sibling work', f.siblingProjectId);
    await area(f);
    while (eventsOf(held.frames).length < 4) await held.until(held.frames.length + 1);
    while (eventsOf(hers.frames).length < 4) await hers.until(hers.frames.length + 1);
    expect(held.frames[0]?.kind).toBe('heartbeat');
    expect(eventsOf(held.frames)).toEqual((await poll(f, ada.headers, start.cursor)).events);
    expect(eventsOf(held.frames)).toEqual([
      { type: 'request.created', id: missed },
      { type: 'request.created', id: made },
      { type: 'request.created', id: theirs },
      { type: 'areas.changed' },
    ]);
    expect(eventsOf(hers.frames)).toEqual((await poll(f, grace.headers, start.cursor)).events);
    const beats = () => held.frames.filter((frame) => frame.kind === 'heartbeat').length;
    while (beats() < 2) await held.until(held.frames.length + 1);
    const last = held.frames.at(-1)?.cursor;
    expect((await poll(f, ada.headers, last)).events).toEqual([]);
    held.stop();
    hers.stop();
  });

  it('tells a reconnect after missed events to re-read', async () => {
    const f = await siteFixture();
    registerPlaceEvents(new PlaceEventHub({ kept: 1 }));
    const ada = await f.person('ada@example.com', 'viewer');
    const start = await poll(f, ada.headers);
    await work(f, 'One');
    await work(f, 'Two');
    const held = await hold(f, ada.headers, start.cursor);
    const [first] = await held.until(1);
    expect(first?.kind).toBe('reread');
    held.stop();
  });

  it('ends the stream at the next heartbeat once the grant is removed', async () => {
    const f = await siteFixture();
    registerSiteStreams(new SiteStreams(20));
    const ada = await f.person('ada@example.com', 'viewer');
    const held = await hold(f, ada.headers);
    await held.until(2);
    for (const grant of await f.people.grantsFor(ada.id)) await f.people.remove(grant.id);
    await held.ended;
    expect(getSiteStreams().count).toBe(0);
    await request(f.app).get(`${base()}/events?wait=0`).set(ada.headers).expect(404);
  });

  it('ends the stream at the next heartbeat once the token is no longer good', async () => {
    const f = await siteFixture();
    registerSiteStreams(new SiteStreams(20));
    const ada = await f.person('ada@example.com', 'viewer');
    const held = await hold(f, ada.headers);
    await held.until(1);
    await f.h.sites.remove(f.site.id);
    await held.ended;
    expect(getSiteStreams().count).toBe(0);
  });

  it('ends every open stream on shutdown, and the reader stops when it may not come back', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const held = await hold(f, ada.headers);
    await held.until(1);
    expect(getSiteStreams().count).toBe(1);
    getSiteStreams().closeAll();
    await held.ended;
    expect(getSiteStreams().count).toBe(0);

    const events: SiteEvent[] = [];
    const stopper = new AbortController();
    const reading = readSiteEvents(
      { baseUrl: urlOf(f), headers: () => ada.headers },
      {
        productId,
        signal: stopper.signal,
        onEvent: (event) => {
          events.push(event);
          for (const grant of granted) void f.people.remove(grant.id);
          getSiteStreams().closeAll();
        },
        onReread: () => {
          events.length = 0;
        },
        retryMs: 5,
      },
    );
    const granted = await f.people.grantsFor(ada.id);
    while (getSiteStreams().count === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const made = await work(f, 'Export');
    await reading;
    expect(events).toEqual([{ type: 'request.created', id: made }]);
  });
});
