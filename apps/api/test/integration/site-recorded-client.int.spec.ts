import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { workItemInputSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getSiteStreams } from '../../src/platform/features/middleware/site-stream.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { createWorkItem } from '../../src/work-tracking/core/work-items/work-item-service.js';
import type { SiteFixture } from '../_helpers/site.js';
import { proofBase as base, type ProofWorld, proofWorld } from '../_helpers/site-proof-world.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  createSiteApi,
  readSiteEvents,
  SITE_ROUTES,
  SiteApiError,
  type SiteEvent,
  type SiteRouteName,
  siteCall,
} from '../fixtures/site-client-2026-12-15/index.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { customerId, clientId, productId, projectId } = TEST_IDS;
const RECORDED = fileURLToPath(new URL('../fixtures/site-client-2026-12-15/', import.meta.url));

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function world(role: 'viewer' | 'requester' | 'product_owner'): Promise<ProofWorld> {
  const made = await proofWorld(role);
  fixture = made.f;
  return made;
}

function urlOf(f: SiteFixture): string {
  return `http://127.0.0.1:${String((f.app.address() as AddressInfo).port)}`;
}

function client(w: ProofWorld, headers: Record<string, string> = w.headers) {
  return createSiteApi({ baseUrl: urlOf(w.f), headers: () => headers });
}

async function refusal(run: Promise<unknown>): Promise<SiteApiError> {
  const caught: unknown = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(caught instanceof SiteApiError)) throw new Error('the call was not refused');
  return caught;
}

async function newWork(title: string) {
  return createWorkItem(
    workItemInputSchema.parse({
      kind: 'request',
      status: 'todo',
      customerId,
      clientId,
      projectIds: [projectId],
      title,
      description: `${title} text`,
      functionalAreas: [],
    }),
    person('auth0|operator'),
    EVERYONE,
  );
}

describe('the client recorded on 2026-12-15 against today’s Core', () => {
  it('is kept apart: it imports nothing of today’s sources', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the fixture folder beside this spec.
    const files = readdirSync(RECORDED).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const name of files) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file of the fixture folder.
      const source = readFileSync(`${RECORDED}${name}`, 'utf8');
      const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1] ?? '');
      expect(
        imports.filter((from) => from !== 'zod' && !/^\.\/[\w-]+\.js$/.test(from)),
        name,
      ).toEqual([]);
    }
  });

  it('reads every answer it knows', async () => {
    const w = await world('product_owner');
    const api = client(w);
    const place = { productId };
    const one = { productId, id: w.itemId };
    const me = await api.me();
    expect(me.places.map((entry) => entry.productId)).toContain(productId);
    await api.call('rememberPlace', { body: { productId, projectId: null } });
    expect((await api.me()).lastPlace).toEqual({ productId, projectId: null });
    const settings = await api.call('workListSettings', { params: place });
    const saved = await api.call('saveWorkListSettings', {
      params: place,
      body: { ...settings.data, groupBy: 'none' },
    });
    expect(saved.data.groupBy).toBe('none');
    for (const grouping of ['area', 'status', 'kind', 'askedBy', 'none']) {
      await api.call('saveWorkListSettings', {
        params: place,
        body: { ...settings.data, grouping },
      });
      expect((await api.call('workListSettings', { params: place })).data.groupBy).toBe(
        grouping === 'area' ? 'area' : 'none',
      );
    }
    const areas = await api.call('areas', { params: place });
    expect(areas.data.map((area) => area.name)).toContain('Payments');
    const list = await api.call('requests', { params: place });
    expect(list.data.requests.map((row) => row.id)).toContain(w.itemId);
    const detail = await api.call('request', { params: one });
    expect(detail.data.notes).toHaveLength(1);
    expect(detail.data.files).toHaveLength(1);
    expect(detail.data.status.bucket).toBe('in_flight');
    const similar = await api.call('similarRequests', { params: place, query: { text: 'Export' } });
    expect(Array.isArray(similar.data.similar)).toBe(true);
    const related = await api.call('relatedRequests', { params: place, body: { ids: [w.itemId] } });
    expect(related.data.related.map((row) => row.id)).toEqual([w.itemId]);
    const workflow = await api.call('requestWorkflow', { params: one });
    expect(workflow.data.changes).toHaveLength(1);
    const stations = await api.call('progressStations', { params: place });
    expect(stations.data.stations.length).toBeGreaterThan(0);
    const events = await api.call('events', { params: place, query: { wait: '0' } });
    expect(typeof events.data.cursor).toBe('string');
    expect(await api.call('file', { params: { productId, id: w.fileId } })).toBeNull();
    const called: SiteRouteName[] = [
      'me',
      'rememberPlace',
      'workListSettings',
      'saveWorkListSettings',
      'areas',
      'requests',
      'request',
      'similarRequests',
      'relatedRequests',
      'requestWorkflow',
      'progressStations',
      'events',
      'file',
    ];
    expect(called.toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(SITE_ROUTES).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('reads each error as its code', async () => {
    const w = await world('viewer');
    const api = client(w);
    const missing = await refusal(api.call('request', { params: { productId, id: randomUUID() } }));
    expect(missing).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(missing.correlationId).toEqual(expect.any(String));
    const elsewhere = await refusal(api.call('areas', { params: { productId: randomUUID() } }));
    expect(elsewhere.code).toBe('NOT_FOUND');
    const malformed = await refusal(
      api.call('saveWorkListSettings', { params: { productId }, body: { groupBy: 'colour' } }),
    );
    expect(malformed).toMatchObject({ code: 'INVALID', status: 400 });
    const options = { baseUrl: urlOf(w.f), headers: () => w.headers };
    const refused = await refusal(
      siteCall(
        options,
        { method: 'POST', path: '/products/:productId/requests', reply: null },
        {
          params: { productId },
          body: { opId: randomUUID(), kind: 'request', title: 'Print', projectId },
        },
      ),
    );
    expect(refused).toMatchObject({ code: 'NOT_ALLOWED', status: 403 });
    const stranger = await refusal(client(w, { ...w.headers, 'x-test-certificate': 'none' }).me());
    expect(['NOT_ALLOWED', 'NOT_FOUND']).toContain(stranger.code);
  });

  it('reads a limit with when it frees up', async () => {
    const w = await world('requester');
    await request(w.f.h.app)
      .put('/api/settings/ask.site.openPerPerson')
      .set({ 'x-test-user': 'auth0|operator' })
      .send({ value: 1, scope: { level: 'global', id: null } });
    const options = { baseUrl: urlOf(w.f), headers: () => w.headers };
    const open = (subject: object) =>
      siteCall(
        options,
        { method: 'POST', path: '/products/:productId/conversations', reply: null },
        { params: { productId }, body: { subject } },
      );
    await open({ kind: 'request', id: w.itemId });
    const limited = await refusal(open({ kind: 'area', id: w.areaId }));
    expect(limited).toMatchObject({ code: 'LIMIT_REACHED', status: 429 });
    expect(limited.reason).toEqual(expect.any(String));
  });

  it('reads today’s place events by polling and by the held stream, a kind it does not know skipped', async () => {
    const w = await world('requester');
    const api = client(w);
    const start = await api.call('events', { params: { productId }, query: { wait: '0' } });
    const opened = await request(w.f.app)
      .post(`${base}/conversations`)
      .set(w.headers)
      .send({ subject: { kind: 'product' } })
      .expect(201);
    const conversationId = (opened.body as { data: { id: string } }).data.id;
    await request(w.f.app)
      .post(`${base}/conversations/${conversationId}/messages`)
      .set(w.headers)
      .send({ clientId: 'c-1', text: 'Hello' })
      .expect(202);
    const made = await newWork('Print');
    const raw = await request(w.f.app)
      .get(`${base}/events?wait=0&after=${encodeURIComponent(start.data.cursor)}`)
      .set(w.headers)
      .expect(200);
    const sent = (raw.body as { data: { events: { type: string }[] } }).data.events;
    expect(sent.map((event) => event.type)).toContain('conversation.event');
    const polled = await api.call('events', {
      params: { productId },
      query: { wait: '0', after: start.data.cursor },
    });
    expect(polled.data.events).toEqual([{ type: 'request.created', id: made.id }]);
    expect(polled.data.cursor).toBe((raw.body as { data: { cursor: string } }).data.cursor);

    const stopper = new AbortController();
    const seen: SiteEvent[] = [];
    let rereads = 0;
    const reading = readSiteEvents(
      { baseUrl: urlOf(w.f), headers: () => w.headers },
      {
        productId,
        after: start.data.cursor,
        signal: stopper.signal,
        onEvent: (event) => {
          seen.push(event);
          stopper.abort();
        },
        onReread: () => {
          rereads += 1;
        },
        retryMs: 5,
      },
    );
    await reading;
    getSiteStreams().closeAll();
    expect(seen).toEqual([{ type: 'request.created', id: made.id }]);
    expect(rereads).toBe(0);
  });
});
