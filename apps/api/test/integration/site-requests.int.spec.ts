import { randomUUID } from 'node:crypto';
import { type WorkItemKind, workItemInputSchema } from '@rogo/api-schemas';
import {
  siteCreatedRequestReplySchema,
  siteRequestReplySchema,
  siteRequestsReplySchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getFeatureLinkStore } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { getWorkItemNoteStore } from '../../src/work-tracking/core/work-items/ports/WorkItemNoteStore.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { byText, OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const STATIONS = [
  'intake',
  'queued',
  'design',
  'design_review',
  'plan',
  'plan_review',
  'build',
  'final_review',
  'done',
];
const idsOf = (data: List) => data.requests.map((row) => row.id).toSorted(byText);
const { customerId, clientId, productId, projectId } = TEST_IDS;
const DAY = 86_400_000;
const base = (product: string = productId) => `/site/v1/products/${product}`;

interface Author {
  id: string;
  name: string;
  me: boolean;
}
interface Row {
  id: string;
  number: string | null;
  kind: string;
  title: string;
  text: string;
  createdBy: Author;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  areaIds: string[];
  projectIds: string[];
  status: Status;
}
interface Status {
  bucket: string;
  label: string;
  station: string | null;
  computedAt: string;
  upToDate: boolean;
}
interface Detail extends Row {
  notes: { id: string; text: string; createdBy: Author; createdAt: string }[];
  files: { id: string; name: string; contentType: string; bytes: number; createdAt: string }[];
}
interface List {
  requests: Row[];
  olderDone: string | null;
}

const OWN: Record<WorkItemKind, Record<string, unknown>> = {
  initiative: { successMeasure: 'More' },
  epic: {},
  request: {},
  bug: { severity: 'high', expected: 'It works' },
  tech_debt: { cost: 'Slow' },
};

function store() {
  return getWorkItemStore() as FakeWorkItemStore;
}

async function work(
  by: string,
  title: string,
  over: { kind?: WorkItemKind; projectIds?: string[] } = {},
) {
  const kind = over.kind ?? 'request';
  const input = workItemInputSchema.parse({
    kind,
    status: 'todo',
    customerId,
    clientId,
    projectIds: kind === 'initiative' ? [] : (over.projectIds ?? [projectId]),
    title,
    description: `${title} text`,
    functionalAreas: [],
    // eslint-disable-next-line security/detect-object-injection -- kind is a closed WorkItemKind.
    ...OWN[kind],
  });
  return store().create(input, person(by));
}

async function finish(id: string, daysAgo: number) {
  const item = await store().findById(customerId, id, EVERYONE);
  if (!item) throw new Error('missing item');
  const done = await store().setStatus(
    customerId,
    id,
    { status: 'done', cancelReason: null, duplicateOfId: null },
    item.updatedAt,
  );
  store().completions.set(id, new Date(Date.now() - daysAgo * DAY));
  return done;
}

async function list(f: SiteFixture, headers: Record<string, string>, query = '') {
  const reply = await request(f.app).get(`${base()}/requests${query}`).set(headers).expect(200);
  return (reply.body as { data: List }).data;
}

async function one(f: SiteFixture, headers: Record<string, string>, id: string, query = '') {
  const reply = await request(f.app)
    .get(`${base()}/requests/${id}${query}`)
    .set(headers)
    .expect(200);
  return (reply.body as { data: Detail }).data;
}

async function idea(f: SiteFixture, title: string, project: string = projectId) {
  const reply = await request(f.h.app)
    .post('/api/product/ideas')
    .set(OPERATOR)
    .send({ customerId, opId: randomUUID(), projectId: project, title });
  if (reply.status !== 201) throw new Error(`idea: ${JSON.stringify(reply.body)}`);
  return (reply.body as { data: { id: string } }).data;
}

describe('GET /site/v1/products/{id}/requests', () => {
  it('keeps expected result and severity on a bug alone from creation through list and detail', async () => {
    const f = await siteFixture();
    const { headers } = await f.person('ada@example.com', 'requester');
    const fields = { severity: 'critical', expected: 'The file downloads.' };
    for (const kind of ['bug', 'request']) {
      const made = await request(f.app)
        .post(`${base()}/requests`)
        .set(headers)
        .send({
          kind,
          projectId,
          title: 'Download',
          text: 'Export data',
          opId: randomUUID(),
          ...fields,
        })
        .expect(201);
      const created = siteCreatedRequestReplySchema.parse(made.body).data;
      const listed = await request(f.app).get(`${base()}/requests`).set(headers).expect(200);
      const row = siteRequestsReplySchema
        .parse(listed.body)
        .data.requests.find((r) => r.id === created.id);
      const read = await request(f.app)
        .get(`${base()}/requests/${created.id}`)
        .set(headers)
        .expect(200);
      const detail = siteRequestReplySchema.parse(read.body).data;
      for (const value of [created, row, detail]) {
        expect(value).toMatchObject({ kind });
        if (kind === 'bug') expect(value).toMatchObject(fields);
        else {
          expect(value).not.toHaveProperty('severity');
          expect(value).not.toHaveProperty('expected');
        }
      }
    }
  });

  it.each([
    'viewer',
    'requester',
    'product_owner',
  ] as const)('gives a %s every open request, bug and idea, with who created it', async (role) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const grace = await f.person('grace@example.com', 'requester');
    const mine = await work(siteSubject(f.site.id, ada.id), 'Export');
    const hers = await work(siteSubject(f.site.id, grace.id), 'Crash', { kind: 'bug' });
    const ops = await work('auth0|operator', 'Speed', { kind: 'tech_debt' });
    const epic = await work('auth0|nobody', 'Billing', { kind: 'epic' });
    await work('auth0|operator', 'Grow', { kind: 'initiative' });
    const thought = await idea(f, 'Dark mode');
    const data = await list(f, ada.headers);
    expect(data.olderDone).toBeNull();
    const rows = new Map(data.requests.map((row) => [row.id, row]));
    expect([...rows.keys()].toSorted(byText)).toEqual(
      [mine.id, hers.id, ops.id, epic.id, thought.id].toSorted(byText),
    );
    expect(rows.get(mine.id)).toEqual({
      id: mine.id,
      number: expect.stringMatching(/-1$/) as string,
      kind: 'request',
      title: 'Export',
      text: 'Export text',
      createdBy: { id: ada.id, name: 'ada', me: true },
      createdAt: mine.createdAt.toISOString(),
      updatedAt: mine.updatedAt.toISOString(),
      doneAt: null,
      areaIds: [],
      projectIds: [projectId],
      components: [],
      status: {
        bucket: 'not_started',
        label: 'Not started',
        station: null,
        waitingOn: null,
        changedAt: mine.updatedAt.toISOString(),
        sentence: 'No work has started yet.',
        stations: STATIONS.map((id) => ({ id, state: 'ahead' })),
        released: { state: 'not_released', at: null },
        computedAt: expect.any(String) as string,
        upToDate: true,
      },
    });
    expect(rows.get(thought.id)?.status).toMatchObject({ bucket: 'not_started', label: 'Idea' });
    expect(rows.get(hers.id)).toMatchObject({
      kind: 'bug',
      createdBy: { id: grace.id, name: 'grace', me: false },
    });
    expect(rows.get(ops.id)).toMatchObject({ kind: 'request' });
    expect(rows.get(ops.id)?.createdBy.me).toBe(false);
    expect(rows.get(epic.id)).toMatchObject({ kind: 'request' });
    expect(rows.get(epic.id)?.createdBy).toEqual({
      id: expect.stringMatching(/^unknown-[0-9a-f]{16}$/) as string,
      name: 'Unknown',
      me: false,
    });
    expect(rows.get(thought.id)).toMatchObject({
      number: null,
      kind: 'idea',
      title: 'Dark mode',
      text: '',
      doneAt: null,
      areaIds: [],
    });
    const text = JSON.stringify(data);
    for (const internal of [
      customerId,
      clientId,
      'auth0|nobody',
      'site:',
      '@example.com',
      'tech_debt',
    ])
      expect(text).not.toContain(internal);
  });

  it('answers the row read by id with the row of the list, plus notes and files', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const grace = await f.person('grace@example.com', 'viewer');
    const repositoryId = await f.repository(projectId);
    const area = await f.area('Payments', { repositoryId });
    const made = await request(f.h.app)
      .post(`/api/product/products/${productId}/work-items`)
      .set(OPERATOR)
      .send({
        customerId,
        opId: randomUUID(),
        projectId,
        areaIds: [area.id],
        keepAttachmentIds: [],
        draft: {
          kind: 'request',
          status: 'todo',
          customerId,
          clientId,
          projectIds: [projectId],
          title: 'Refunds',
          description: 'Refund a payment',
          functionalAreas: [],
        },
      })
      .expect(201);
    const { id } = (made.body as { data: { id: string } }).data;
    const sub = siteSubject(f.site.id, grace.id);
    await getWorkItemNoteStore().add({
      workItemId: id,
      customerId,
      body: 'Also for cards',
      createdBy: sub,
      opId: 'op-1',
    });
    const file = await getAttachments().upload(person(sub), {
      customerId,
      filename: 'screen.png',
      contentType: 'image/png',
      content: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
    });
    await getAttachments().link(customerId, { kind: 'work_item', id }, [file.id]);
    const thought = await idea(f, 'Dark mode');
    const rows = await list(f, ada.headers);
    for (const row of rows.requests) {
      const { notes, files, ...read } = await one(f, ada.headers, row.id);
      expect({ ...read, status: null }).toEqual({ ...row, status: null });
      expect(Array.isArray(notes) && Array.isArray(files)).toBe(true);
    }
    const detail = await one(f, ada.headers, id);
    expect(detail.areaIds).toEqual([area.id]);
    expect(detail.notes).toEqual([
      {
        id: expect.any(String) as string,
        text: 'Also for cards',
        createdBy: { id: grace.id, name: 'grace', me: false },
        createdAt: expect.any(String) as string,
      },
    ]);
    expect(detail.files).toEqual([
      {
        id: file.id,
        name: 'screen.png',
        contentType: 'image/png',
        bytes: 11,
        createdAt: expect.any(String) as string,
      },
    ]);
    expect((await one(f, grace.headers, id)).notes[0]?.createdBy.me).toBe(true);
    expect(await one(f, ada.headers, thought.id)).toMatchObject({
      kind: 'idea',
      number: null,
      notes: [],
      files: [],
    });
    const served = await request(f.app)
      .get(`${base()}/files/${file.id}`)
      .set(ada.headers)
      .expect(200);
    expect(served.headers['cache-control']).toBe('no-store');
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect((served.body as Buffer).byteLength).toBe(11);
  });

  it('keeps done work for 90 days in the list and pages what is older', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const made = new Map<number, string>();
    for (const days of [31, 89.9, 91, 200, 400]) {
      const item = await work('auth0|operator', `Done ${String(days)}`);
      await finish(item.id, days);
      made.set(days, item.id);
    }
    const open = await work('auth0|operator', 'Open');
    const data = await list(f, ada.headers);
    const ids = data.requests.map((row) => row.id);
    expect(new Set(ids)).toEqual(new Set([made.get(31), made.get(89.9), open.id]));
    expect(data.requests.find((row) => row.id === made.get(31))?.doneAt).toEqual(
      expect.any(String),
    );
    expect(data.olderDone).toEqual(expect.any(String));
    const first = await list(f, ada.headers, `?done=before:${data.olderDone ?? ''}&limit=2`);
    expect(first.requests.map((row) => row.id)).toEqual([made.get(91), made.get(200)]);
    expect(first.olderDone).toEqual(expect.any(String));
    const second = await list(f, ada.headers, `?done=before:${first.olderDone ?? ''}&limit=2`);
    expect(second.requests.map((row) => row.id)).toEqual([made.get(400)]);
    expect(second.olderDone).toBeNull();
    expect((await one(f, ada.headers, made.get(400) ?? '')).title).toBe('Done 400');
    const bad = await request(f.app)
      .get(`${base()}/requests?done=before:bm90LWEtY3Vyc29y`)
      .set(ada.headers)
      .expect(400);
    expect(bad.body).toEqual({ error: { code: 'INVALID', message: expect.any(String) } });
  });

  it('keeps the completion time through an edit and clears it on reopen', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const item = await work('auth0|operator', 'Ship');
    const done = await finish(item.id, 91);
    const doneAt = (await one(f, ada.headers, item.id)).doneAt;
    expect(doneAt).toEqual(expect.any(String));
    const edited = await store().update(
      customerId,
      item.id,
      workItemInputSchema.parse({
        kind: 'request',
        status: 'done',
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Ship it',
        description: 'Later text',
        functionalAreas: [],
      }),
      done.updatedAt,
    );
    const after = await one(f, ada.headers, item.id);
    expect(after).toMatchObject({ title: 'Ship it', doneAt });
    expect((await list(f, ada.headers)).requests).toEqual([]);
    await store().setStatus(
      customerId,
      item.id,
      { status: 'todo', cancelReason: null, duplicateOfId: null },
      edited.updatedAt,
    );
    const reopened = await list(f, ada.headers);
    expect(reopened.requests.map((row) => [row.id, row.doneAt])).toEqual([[item.id, null]]);
    expect(reopened.olderDone).toBeNull();
  });

  it('includes all work in the product for legacy queries', async () => {
    const f = await siteFixture();
    const all = await f.person('all@example.com', 'product_owner');
    const one_ = await f.person('one@example.com', 'requester', {
      kind: 'product',
      id: TEST_IDS.productId,
    });
    const here = await work('auth0|operator', 'Here');
    const there = await work('auth0|operator', 'There', { projectIds: [f.siblingProjectId] });
    const hereIdea = await idea(f, 'Idea here');
    const thereIdea = await idea(f, 'Idea there', f.siblingProjectId);
    const file = await getAttachments().upload(person('auth0|operator'), {
      customerId,
      filename: 'notes.txt',
      contentType: 'text/plain',
      content: Buffer.from('there'),
    });
    await getAttachments().link(customerId, { kind: 'work_item', id: there.id }, [file.id]);
    expect(idsOf(await list(f, all.headers))).toEqual(
      [here.id, there.id, hereIdea.id, thereIdea.id].toSorted(byText),
    );
    expect(idsOf(await list(f, all.headers, `?project=${f.siblingProjectId}`))).toEqual(
      [here.id, there.id, hereIdea.id, thereIdea.id].toSorted(byText),
    );
    expect(idsOf(await list(f, one_.headers))).toEqual(
      [here.id, there.id, hereIdea.id, thereIdea.id].toSorted(byText),
    );
    const http = request(f.app);
    for (const hidden of [randomUUID(), 'not-an-id']) {
      const reply = await http.get(`${base()}/requests/${hidden}`).set(one_.headers).expect(404);
      expect(reply.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
    }
    await http
      .get(`${base()}/requests/${there.id}?project=${projectId}`)
      .set(all.headers)
      .expect(200);
    await http.get(`${base()}/files/${file.id}`).set(one_.headers).expect(200);
    await http.get(`${base()}/files/${file.id}?project=${projectId}`).set(all.headers).expect(200);
    await http.get(`${base()}/files/${randomUUID()}`).set(all.headers).expect(404);
    await http.get(`${base()}/files/${file.id}`).set(all.headers).expect(200);
    await http
      .get(`${base()}/requests?project=${f.siblingProjectId}`)
      .set(one_.headers)
      .expect(200);
  });

  it('answers not found for a place outside the person’s and for another customer’s', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'product_owner', {
      kind: 'product',
      id: f.otherProductId,
    });
    const item = await work('auth0|operator', 'Hidden');
    const http = request(f.app);
    for (const path of [
      `${base()}/requests`,
      `${base()}/requests/${item.id}`,
      `${base(f.other.productId)}/requests`,
      `${base(f.otherProductId)}/requests/${item.id}`,
    ]) {
      const reply = await http.get(path).set(ada.headers).expect(404);
      expect(reply.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
    }
    expect(await http.get(`${base(f.otherProductId)}/requests`).set(ada.headers)).toMatchObject({
      status: 200,
      body: { data: { requests: [], olderDone: null } },
    });
  });
});

it('pages by the last member completion and root id across equal dates', async () => {
  const f = await siteFixture();
  const ada = await f.person('ada@example.com', 'viewer', { kind: 'product', id: productId });
  const root = await work('auth0|operator', 'Collect');
  const other = await work('auth0|operator', 'Display', { projectIds: [f.siblingProjectId] });
  const lone = await work('auth0|operator', 'Independent');
  for (const [id, project] of [
    [root.id, projectId],
    [other.id, f.siblingProjectId],
  ] as const) {
    await getFeatureLinkStore().replaceAreas({
      customerId,
      productId,
      projectId: project,
      workItemId: id,
      by: 'auth0|operator',
      opId: randomUUID(),
      areaIds: [],
      baseVersion: 0,
      request: { id: root.id, title: 'Invoices', text: 'Export' },
    });
  }
  await finish(root.id, 120);
  await finish(lone.id, 100);
  const open = await list(f, ada.headers);
  expect(open.requests).toMatchObject([{ id: root.id, doneAt: null }]);
  await finish(other.id, 89.99);
  expect(idsOf(await list(f, ada.headers))).toEqual([root.id]);
  const stamp = new Date(Date.now() - 100 * DAY);
  for (const id of [other.id, lone.id]) store().completions.set(id, stamp);
  const recent = await list(f, ada.headers);
  expect(recent.requests).toHaveLength(0);
  const first = await list(f, ada.headers, `?done=before:${recent.olderDone ?? ''}&limit=1`);
  const second = await list(f, ada.headers, `?done=before:${first.olderDone ?? ''}&limit=1`);
  expect([...first.requests, ...second.requests].map((row) => row.id)).toEqual(
    [root.id, lone.id].toSorted(byText).toReversed(),
  );
  expect(second.olderDone).toBeNull();
});
