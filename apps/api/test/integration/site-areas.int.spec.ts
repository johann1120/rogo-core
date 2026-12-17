import { randomUUID } from 'node:crypto';
import { siteAreaReplySchema, siteAreasReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../src/platform/core/domain/settings/product-subjects.js';
import { byText, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { customerId, productId, projectId, repositoryId } = TEST_IDS;
const query = (project?: string) => (project ? `?project=${project}` : '');
const path = (product: string, project?: string) =>
  `/site/v1/products/${product}/areas${query(project)}`;
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).toSorted(byText);

interface Row {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  archived: boolean;
  version: number;
}

async function seed(f: SiteFixture) {
  const here = await f.repository(projectId);
  const there = await f.repository(f.siblingProjectId);
  const payments = await f.area('Payments', { repositoryId: here });
  const refunds = await f.area('Refunds', { repositoryId: here, parentId: payments.id });
  const partial = await f.area('Partial refunds', { parentId: refunds.id });
  const search = await f.area('Search', { repositoryId: there });
  return { here, there, payments, refunds, partial, search };
}

async function read(f: SiteFixture, headers: Record<string, string>, project?: string) {
  const reply = await request(f.app).get(path(productId, project)).set(headers).expect(200);
  return (reply.body as { data: Row[] }).data;
}

describe('GET /site/v1/products/{id}/areas', () => {
  it.each([
    'viewer',
    'requester',
    'product_owner',
  ] as const)('gives a %s the tree with the version an edit carries', async (role) => {
    const f = await siteFixture();
    const s = await seed(f);
    const ada = await f.person('ada@example.com', role);
    const rows = await read(f, ada.headers);
    const row = (id: string) => rows.find((entry) => entry.id === id);
    const fields = { archived: false, canAdd: true, version: expect.any(Number) as number };
    expect(rows).toHaveLength(4);
    expect(row(s.payments.id)).toMatchObject({ name: 'Payments', parentId: null, ...fields });
    expect(row(s.refunds.id)).toEqual({
      id: s.refunds.id,
      name: 'Refunds',
      parentId: s.payments.id,
      order: 0,
      ...fields,
    });
    expect(row(s.partial.id)).toMatchObject({ parentId: s.refunds.id, order: 0, ...fields });
    expect(row(s.search.id)).toMatchObject({ name: 'Search', parentId: null, ...fields });
    expect(new Set([row(s.payments.id)?.order, row(s.search.id)?.order])).toEqual(new Set([0, 1]));
    const text = JSON.stringify(rows);
    for (const internal of [repositoryId, s.there, 'Repo', 'Test Repository', 'functional', 'sync'])
      expect(text).not.toContain(internal);
  });

  it.each([
    1, 2,
  ])('agrees with creation at and below each synchronized level with depth %i', async (depth) => {
    const f = await siteFixture();
    const { payments, refunds, partial } = await seed(f);
    const { headers } = await f.person('owner@example.com', 'product_owner');
    await f.h.settings.set(
      PRODUCT_AREA_SYNC_DEPTH.key,
      { level: 'customer', id: customerId },
      depth,
      'ada',
    );
    const tree = siteAreasReplySchema.parse(
      (await request(f.app).get(path(productId, projectId)).set(headers).expect(200)).body,
    );
    const permits = (id: string) => tree.data.find((row) => row.id === id)?.canAdd;
    expect([
      tree.canAddRoot,
      permits(payments.id),
      permits(refunds.id),
      permits(partial.id),
    ]).toEqual([false, depth === 1, true, true]);
    for (const parentId of [null, payments.id, refunds.id, partial.id]) {
      const allowed = parentId === null ? tree.canAddRoot : permits(parentId);
      const response = await request(f.app)
        .post(path(productId, projectId))
        .set(headers)
        .send({ opId: randomUUID(), name: 'Another', parentId })
        .expect(allowed ? 201 : 400);
      if (allowed) expect(siteAreaReplySchema.parse(response.body).data.canAdd).toBe(true);
      else
        expect(response.body).toMatchObject({
          error: { code: 'INVALID', reason: 'area_level_closed' },
        });
    }
  });

  it('closes an archived subtree, including descendants whose own version has not changed', async () => {
    const f = await siteFixture();
    const { payments, refunds, partial } = await seed(f);
    const { headers } = await f.person('owner@example.com', 'product_owner');
    await request(f.app)
      .put(`${path(productId)}/${payments.id}/archive`)
      .set(headers)
      .send({ opId: randomUUID(), version: payments.version, archived: true })
      .expect(200);
    const tree = siteAreasReplySchema.parse(
      (await request(f.app).get(path(productId)).set(headers).expect(200)).body,
    );
    for (const parent of [payments, refunds, partial]) {
      const entry = tree.data.find((row) => row.id === parent.id);
      expect(entry?.canAdd).toBe(false);
      const result = await request(f.app)
        .post(path(productId))
        .set(headers)
        .send({
          opId: randomUUID(),
          name: 'Too late',
          parentId: parent.id,
          parentVersion: entry?.version,
        })
        .expect(400);
      expect(result.body).toMatchObject({
        error: { code: 'INVALID', reason: 'area_level_closed' },
      });
    }
    expect(await read(f, headers)).toHaveLength(4);
  });

  it.each([
    'rename',
    'archive',
  ])('fences a concurrent %s after replaying a completed creation', async (edit) => {
    const f = await siteFixture();
    const { partial } = await seed(f);
    const { headers } = await f.person('owner@example.com', 'product_owner');
    const body = {
      opId: randomUUID(),
      name: 'Full refunds',
      parentId: partial.id,
      parentVersion: partial.version,
    };
    const add = (input: typeof body) =>
      request(f.app).post(path(productId)).set(headers).send(input);
    const created = await add(body).expect(201);
    const url = `${path(productId)}/${partial.id}`;
    const command = { opId: randomUUID(), version: partial.version };
    const change =
      edit === 'rename'
        ? request(f.app)
            .patch(url)
            .set(headers)
            .send({ ...command, name: 'Updated' })
        : request(f.app)
            .put(url + '/archive')
            .set(headers)
            .send({ ...command, archived: true });
    await change.expect(200);
    const stale = await add({ ...body, opId: randomUUID() }).expect(400);
    expect(stale.body).toMatchObject({ error: { code: 'INVALID', reason: 'stale_version' } });
    const retry = await add(body).expect(201);
    expect(siteAreaReplySchema.parse(retry.body).data.id).toBe(
      siteAreaReplySchema.parse(created.body).data.id,
    );
    const reused = await add({ ...body, parentVersion: partial.version + 1 }).expect(400);
    expect(reused.body).toMatchObject({ error: { code: 'INVALID', reason: 'operation_reused' } });
    expect(await read(f, headers)).toHaveLength(5);
  });

  it('returns the product tree even for a legacy project query', async () => {
    const f = await siteFixture();
    const s = await seed(f);
    const all = await f.person('all@example.com', 'viewer');
    const one = await f.person('one@example.com', 'viewer', {
      kind: 'product',
      id: TEST_IDS.productId,
    });
    const mine = [s.search.id, s.payments.id, s.refunds.id, s.partial.id].toSorted(byText);
    expect(ids(await read(f, all.headers, projectId))).toEqual(mine);
    expect(ids(await read(f, all.headers, f.siblingProjectId))).toEqual(mine);
    expect(ids(await read(f, one.headers))).toEqual(mine);
    expect(ids(await read(f, one.headers, projectId))).toEqual(mine);
    await request(f.app).get(path(productId, f.siblingProjectId)).set(one.headers).expect(200);
  });

  it('answers not found outside the person’s places and another customer’s product', async () => {
    const f = await siteFixture();
    await seed(f);
    const ada = await f.person('ada@example.com', 'product_owner', {
      kind: 'product',
      id: f.otherProductId,
    });
    for (const outside of [path(productId), path(f.other.productId), path(productId, projectId)]) {
      const reply = await request(f.app).get(outside).set(ada.headers).expect(404);
      expect(reply.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
    }
    expect((await request(f.app).get(path(f.otherProductId)).set(ada.headers)).body).toEqual({
      data: [],
      canAddRoot: false,
    });
  });
});
