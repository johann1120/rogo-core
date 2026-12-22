import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  createSiteApi,
  type SiteArea,
  type SiteRequestDetail,
  siteAreaReplySchema,
  siteCreatedRequestReplySchema,
  siteErrorSchema,
  siteEventsReplySchema,
  siteFileReplySchema,
  siteNoteReplySchema,
} from '@rogo/site-api';
import request, { type Response } from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const { productId, projectId } = TEST_IDS;
const base = (product: string = productId) => `/site/v1/products/${product}`;
const op = () => randomUUID();
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const ONE = `?project=${projectId}`;

type Headers = Record<string, string>;

function refusal(reply: Response) {
  return siteErrorSchema.parse(reply.body).error;
}

async function create(f: SiteFixture, headers: Headers, body: Record<string, unknown>) {
  return request(f.app)
    .post(`${base()}/requests${ONE}`)
    .set(headers)
    .send({ opId: op(), kind: 'request', title: 'Export', text: 'Export the list', ...body });
}

async function created(f: SiteFixture, headers: Headers, body: Record<string, unknown> = {}) {
  const reply = await create(f, headers, body);
  expect(reply.status).toBe(201);
  return siteCreatedRequestReplySchema.parse(reply.body).data;
}

function items() {
  return [...(getWorkItemStore() as FakeWorkItemStore).items.values()];
}

describe('POST /site/v1/products/{id}/requests', () => {
  it.each([
    'requester',
    'product_owner',
  ] as const)('lets a %s create a request, a bug and an idea as themselves', async (role) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const start = siteEventsReplySchema.parse(
      (await request(f.app).get(`${base()}/events?wait=0`).set(ada.headers)).body,
    ).data;
    const made = await created(f, ada.headers);
    expect(made).toMatchObject({
      kind: 'request',
      title: 'Export',
      text: 'Export the list',
      createdBy: { id: ada.id, me: true },
      projectIds: [projectId],
      notes: [],
      files: [],
    });
    expect(made.number).toMatch(/-\d+$/);
    const bug = await created(f, ada.headers, { kind: 'bug', title: 'Crash' });
    expect(bug).toMatchObject({ kind: 'bug', createdBy: { me: true } });
    const idea = await created(f, ada.headers, { kind: 'idea', title: 'Dark mode', text: '' });
    expect(idea).toMatchObject({ kind: 'idea', number: null, createdBy: { id: ada.id, me: true } });
    const listed = await request(f.app).get(`${base()}/requests`).set(ada.headers).expect(200);
    const ids = (listed.body as { data: { requests: { id: string }[] } }).data.requests.map(
      (row) => row.id,
    );
    expect(ids).toEqual(expect.arrayContaining([made.id, bug.id, idea.id]));
    const events = siteEventsReplySchema.parse(
      (await request(f.app).get(`${base()}/events?wait=0&after=${start.cursor}`).set(ada.headers))
        .body,
    ).data.events;
    for (const id of [made.id, bug.id, idea.id])
      expect(events).toContainEqual({ type: 'request.created', id });
  });

  it('refuses a viewer, a person with no role and a product of another customer', async () => {
    const f = await siteFixture();
    const viewer = await f.person('vera@example.com', 'viewer');
    const nobody = await f.person('nobody@example.com');
    const ada = await f.person('ada@example.com', 'requester');
    expect((await create(f, viewer.headers, {})).status).toBe(403);
    expect((await create(f, nobody.headers, {})).status).toBe(404);
    const elsewhere = await request(f.app)
      .post(`${base(f.other.productId)}/requests`)
      .set(ada.headers)
      .send({ opId: op(), kind: 'request', title: 'Export', text: 'x' });
    expect(elsewhere.status).toBe(404);
    expect(items()).toEqual([]);
  });

  it('uses the only eligible project without a hint and refuses foreign projects', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const body = { opId: op(), kind: 'request', title: 'Export', text: 'Export the list' };
    const none = await request(f.app).post(`${base()}/requests`).set(ada.headers).send(body);
    expect(none.status).toBe(201);
    expect(siteCreatedRequestReplySchema.parse(none.body).data.projectIds).toEqual([projectId]);
    const named = await request(f.app)
      .post(`${base()}/requests`)
      .set(ada.headers)
      .send({ ...body, projectId });
    expect(named.status).toBe(201);
    const foreign = await request(f.app)
      .post(`${base()}/requests`)
      .set(ada.headers)
      .send({ ...body, opId: op(), projectId: f.other.projectId });
    expect(foreign.status).toBe(404);
    const unknownArea = await create(f, ada.headers, { areaIds: [randomUUID()] });
    expect(unknownArea.status).toBe(404);
    const empty = await create(f, ada.headers, { text: '' });
    expect(empty.status).toBe(400);
    expect(items()).toHaveLength(1);
  });

  it('answers a repeated operation id with the first request, and refuses it with another payload', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const grace = await f.person('grace@example.com', 'requester');
    const opId = op();
    const first = await created(f, ada.headers, { opId });
    const again = await created(f, ada.headers, { opId });
    expect(again.id).toBe(first.id);
    const [one, two] = await Promise.all([
      create(f, ada.headers, { opId: 'same-operation-1', title: 'Twice' }),
      create(f, ada.headers, { opId: 'same-operation-1', title: 'Twice' }),
    ]);
    expect([one.status, two.status].filter((status) => status === 201).length).toBeGreaterThan(0);
    expect(items().filter((item) => item.title === 'Twice')).toHaveLength(1);
    const changed = await create(f, ada.headers, { opId, title: 'Something else' });
    expect(changed.status).toBe(400);
    expect(refusal(changed)).toMatchObject({ code: 'INVALID', reason: 'operation_reused' });
    const hers = await created(f, grace.headers, { opId });
    expect(hers.id).not.toBe(first.id);
    const ideaOp = op();
    const idea = await created(f, ada.headers, { opId: ideaOp, kind: 'idea', title: 'Dark mode' });
    expect(
      (await created(f, ada.headers, { opId: ideaOp, kind: 'idea', title: 'Dark mode' })).id,
    ).toBe(idea.id);
    const otherIdea = await create(f, ada.headers, { opId: ideaOp, kind: 'idea', title: 'Light' });
    expect(refusal(otherIdea)).toMatchObject({ reason: 'operation_reused' });
  });

  it('authorizes a retry again: none after the grant is removed', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const opId = op();
    await created(f, ada.headers, { opId });
    for (const grant of await f.people.grantsFor(ada.id)) await f.people.remove(grant.id);
    expect((await create(f, ada.headers, { opId })).status).toBe(404);
  });
});

it('round trips bytes through the shared client and stores a repeat just once', async () => {
  const f = await siteFixture();
  const { headers } = await f.person('ada@example.com', 'requester');
  const { id } = await created(f, headers);
  const api = createSiteApi({
    baseUrl: `http://127.0.0.1:${String((f.app.address() as AddressInfo).port)}`,
    headers: () => headers,
  });
  const input = {
    params: { productId, id },
    query: { name: 'view.png', contentType: 'image/png' },
    data: new Uint8Array(PNG),
  };
  const uploaded = await api.upload(input);
  expect((await api.upload(input)).id).toBe(uploaded.id);
  expect((await api.call('request', input)).data.files).toHaveLength(1);
  expect(await api.download({ params: { productId, id: uploaded.id } })).toEqual({
    ...input.query,
    data: input.data,
  });
});

async function noteSetup() {
  const f = await siteFixture();
  const ada = await f.person('ada@example.com', 'requester');
  const viewer = await f.person('vera@example.com', 'viewer');
  const made = await created(f, ada.headers);
  const idea = await created(f, ada.headers, { kind: 'idea', title: 'Dark mode' });
  return { f, ada, viewer, made, idea };
}

async function read(f: SiteFixture, headers: Headers, id: string) {
  const reply = await request(f.app).get(`${base()}/requests/${id}`).set(headers).expect(200);
  return (reply.body as { data: SiteRequestDetail }).data;
}

function upload(f: SiteFixture, to: string, headers: Headers, content: Buffer) {
  return request(f.app)
    .post(to)
    .set(headers)
    .set('content-type', 'application/octet-stream')
    .send(content);
}

describe('notes and files on a request', () => {
  it('adds a note to a request and to an idea, once per operation id', async () => {
    const { f, ada, viewer, made, idea } = await noteSetup();
    for (const target of [made, idea]) {
      const opId = op();
      const path = `${base()}/requests/${target.id}/notes`;
      const first = await request(f.app)
        .post(path)
        .set(ada.headers)
        .send({ opId, text: ' Also for cards ' });
      expect(first.status).toBe(201);
      const note = siteNoteReplySchema.parse(first.body).data;
      expect(note).toMatchObject({ text: 'Also for cards', createdBy: { id: ada.id, me: true } });
      const again = await request(f.app)
        .post(path)
        .set(ada.headers)
        .send({ opId, text: 'Also for cards' });
      expect(siteNoteReplySchema.parse(again.body).data.id).toBe(note.id);
      const other = await request(f.app).post(path).set(ada.headers).send({ opId, text: 'Other' });
      expect(refusal(other)).toMatchObject({ code: 'INVALID', reason: 'operation_reused' });
      expect((await read(f, ada.headers, target.id)).notes.map((entry) => entry.text)).toEqual([
        'Also for cards',
      ]);
      const refused = await request(f.app)
        .post(path)
        .set(viewer.headers)
        .send({ opId: op(), text: 'No' });
      expect(refused.status).toBe(403);
      await request(f.app).post(path).set(ada.headers).send({ opId: op(), text: ' ' }).expect(400);
    }
    await request(f.app)
      .post(`${base()}/requests/${randomUUID()}/notes`)
      .set(ada.headers)
      .send({ opId: op(), text: 'x' })
      .expect(404);
  });

  it('adds a file, once for the same bytes and name, and checks its type and size', async () => {
    const { f, ada, viewer, made, idea } = await noteSetup();
    for (const target of [made, idea]) {
      const path = `${base()}/requests/${target.id}/files?name=screen.png&contentType=image/png`;
      const first = await upload(f, path, ada.headers, PNG);
      expect(first.status).toBe(201);
      const file = siteFileReplySchema.parse(first.body).data;
      expect(file).toMatchObject({
        name: 'screen.png',
        contentType: 'image/png',
        bytes: PNG.length,
      });
      expect(
        siteFileReplySchema.parse((await upload(f, path, ada.headers, PNG)).body).data.id,
      ).toBe(file.id);
      expect((await read(f, ada.headers, target.id)).files.map((entry) => entry.id)).toEqual([
        file.id,
      ]);
      expect((await upload(f, path, viewer.headers, PNG)).status).toBe(403);
      const wrong = await upload(f, path, ada.headers, Buffer.from('not a picture at all'));
      expect(refusal(wrong)).toMatchObject({ code: 'INVALID', reason: 'file_type' });
      const odd = await upload(
        f,
        `${base()}/requests/${target.id}/files?name=run.exe&contentType=application/x-msdownload`,
        ada.headers,
        PNG,
      );
      expect(refusal(odd)).toMatchObject({ code: 'INVALID', reason: 'file_type' });
      const served = await request(f.app)
        .get(`${base()}/files/${file.id}`)
        .set(ada.headers)
        .expect(200);
      expect(served.headers['cache-control']).toContain('no-store');
    }
    const big = await request(f.app)
      .post(`${base()}/requests/${made.id}/files?name=big.png&contentType=image/png`)
      .set(ada.headers)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.alloc(10 * 1024 * 1024 + 1, 1));
    expect(refusal(big)).toMatchObject({ code: 'INVALID', reason: 'file_too_large' });
  });
});

async function areaSetup() {
  const f = await siteFixture();
  const owner = await f.person('olga@example.com', 'product_owner');
  const ada = await f.person('ada@example.com', 'requester');
  const repositoryId = await f.repository(projectId);
  const top = await f.area('Payments', { repositoryId });
  return { f, owner, ada, top };
}

function area(reply: Response): SiteArea {
  return siteAreaReplySchema.parse(reply.body).data;
}

describe('areas and order for a Product owner', () => {
  it('manages areas below the levels of the repository’s functional areas, by version', async () => {
    const { f, owner, ada, top } = await areaSetup();
    const opId = op();
    const body = { opId, name: 'Partial refunds', parentId: top.id };
    const made = await request(f.app).post(`${base()}/areas`).set(owner.headers).send(body);
    expect(made.status).toBe(201);
    const created_ = area(made);
    expect(created_).toMatchObject({ name: 'Partial refunds', parentId: top.id, archived: false });
    expect(
      area(await request(f.app).post(`${base()}/areas`).set(owner.headers).send(body)).id,
    ).toBe(created_.id);
    const closed = await request(f.app)
      .post(`${base()}/areas`)
      .set(owner.headers)
      .send({ opId: op(), name: 'New top', parentId: null });
    expect(closed.status).toBe(400);
    expect(refusal(closed)).toMatchObject({ code: 'INVALID', reason: 'area_level_closed' });
    const path = `${base()}/areas/${created_.id}`;
    const renamed = await request(f.app)
      .patch(path)
      .set(owner.headers)
      .send({ opId: op(), version: created_.version, name: 'Part refunds' });
    expect(renamed.status).toBe(200);
    expect(area(renamed).name).toBe('Part refunds');
    const stale = await request(f.app)
      .patch(path)
      .set(owner.headers)
      .send({ opId: op(), version: created_.version, name: 'Late' });
    expect(stale.status).toBe(400);
    expect(refusal(stale)).toMatchObject({ code: 'INVALID', reason: 'stale_version' });
    const lifted = await request(f.app)
      .put(`${path}/parent`)
      .set(owner.headers)
      .send({ opId: op(), version: area(renamed).version, parentId: null });
    expect(lifted.status).toBe(400);
    expect(refusal(lifted)).toMatchObject({ reason: 'area_level_closed' });
    const archived = await request(f.app)
      .put(`${path}/archive`)
      .set(owner.headers)
      .send({ opId: op(), version: area(renamed).version, archived: true });
    expect(archived.status).toBe(200);
    expect(area(archived).archived).toBe(true);
    const tree = await request(f.app).get(`${base()}/areas`).set(ada.headers).expect(200);
    expect(
      (tree.body as { data: SiteArea[] }).data.find((entry) => entry.id === created_.id),
    ).toMatchObject({ name: 'Part refunds', archived: true });
    const refused = await request(f.app)
      .post(`${base()}/areas`)
      .set(ada.headers)
      .send({ opId: op(), name: 'Mine', parentId: top.id });
    expect(refused.status).toBe(403);
    await request(f.app)
      .patch(`${base()}/areas/${randomUUID()}`)
      .set(owner.headers)
      .send({ opId: op(), version: 1, name: 'Nope' })
      .expect(404);
  });

  it('puts one request after another, both of the place, and refuses a loop', async () => {
    const { f, owner, ada } = await areaSetup();
    const first = await created(f, ada.headers, { title: 'First' });
    const second = await created(f, ada.headers, { title: 'Second' });
    const idea = await created(f, ada.headers, { kind: 'idea', title: 'Dark mode' });
    const put = (headers: Headers, id: string, afterId: string) =>
      request(f.app)
        .put(`${base()}/requests/${id}/after`)
        .set(headers)
        .send({ opId: op(), afterId });
    expect((await put(owner.headers, second.id, first.id)).status).toBe(204);
    expect((await put(owner.headers, second.id, first.id)).status).toBe(204);
    const orders = await getWorkItemStore().workItemOrder(
      { later: [second.id, first.id] },
      EVERYONE,
    );
    expect(orders.map((row) => [row.workItemId, row.afterWorkItemId])).toEqual([
      [second.id, first.id],
    ]);
    const loop = await put(owner.headers, first.id, second.id);
    expect(loop.status).toBe(400);
    expect(refusal(loop)).toMatchObject({ code: 'INVALID', reason: 'order_loop' });
    expect((await put(ada.headers, second.id, first.id)).status).toBe(403);
    expect((await put(owner.headers, idea.id, first.id)).status).toBe(404);
    expect((await put(owner.headers, second.id, randomUUID())).status).toBe(404);
  });
});

async function setupEdit() {
  const f = await siteFixture();
  const ada = await f.person('ada@example.com', 'requester');
  const original = await created(f, ada.headers);
  const url = `${base()}/requests/${original.id}`;
  const body = {
    opId: op(),
    version: original.version,
    title: 'Print',
    text: 'Print everything',
    areaIds: [],
  };
  const edit = (input = body) => request(f.app).patch(url).set(ada.headers).send(input);
  return { f, original, body, edit, url };
}

describe('PATCH site requests', () => {
  it('accepts one concurrent edit, replays its receipt and refuses a changed payload', async () => {
    const { f, body, edit, original, url } = await setupEdit();
    const other = { ...body, opId: op(), title: 'Download' };
    const results = await Promise.all([edit(), edit(other)]);
    const accepted = results.find((row) => row.status === 200);
    const rejected = results.find((row) => row.status !== 200);
    if (!accepted || !rejected) throw new Error('Expected exactly one accepted edit');
    expect(refusal(rejected)).toMatchObject({ reason: 'stale_version' });
    const winner = siteCreatedRequestReplySchema.parse(accepted.body).data;
    const command = winner.title === body.title ? body : other;
    expect(winner.version).not.toBe(original.version);
    expect(winner.text).toBe(body.text);
    expect(items()[0]?.title).toBe(winner.title);
    expect(siteCreatedRequestReplySchema.parse((await edit(command)).body).data.version).toBe(
      winner.version,
    );
    expect(refusal(await edit({ ...command, text: 'Again' })).reason).toBe('operation_reused');
    const viewer = await f.person('viewer@example.com', 'viewer');
    await request(f.app).patch(url).set(viewer.headers).send(command).expect(403);
  });

  it('rolls back an interrupted edit and resumes it once', async () => {
    const { f, original, edit } = await setupEdit();
    const memory = f.h.product.memory;
    memory.beforeCommit = () => {
      throw new Error('Interrupted');
    };
    const failed = await edit();
    memory.beforeCommit = undefined;
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(items()[0]?.title).toBe(original.title);
    const resumed = siteCreatedRequestReplySchema.parse((await edit()).body).data;
    expect(resumed.title).toBe('Print');
    expect(siteCreatedRequestReplySchema.parse((await edit()).body).data.version).toBe(
      resumed.version,
    );
  });

  it('checks Delivery at the write even when it starts after the read', async () => {
    const { f, original, edit } = await setupEdit();
    const store = getWorkItemStore();
    const before = f.h.product.memory.state.productWork.get(original.id)?.version;
    const write = store.editRequest.bind(store);
    store.editRequest = async (tx, input) => {
      await store.link(
        original.id,
        {
          changeRequestId: op(),
          repositoryId: TEST_IDS.repositoryId,
          covers: [],
          after: [],
          source: { feature: 'manual', id: null },
        },
        EVERYONE,
      );
      await write(tx, input);
    };
    expect(refusal(await edit()).code).toBe('INVALID');
    expect(items()[0]?.title).toBe(original.title);
    expect(f.h.product.memory.state.productWork.get(original.id)?.version).toBe(before);
  });
});
