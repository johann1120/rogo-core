import { randomUUID } from 'node:crypto';
import {
  type InFlightIntakeItem,
  productSubjectPageSchema,
  productTreeSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInFlightItems } from '../../../src/dispatch/core/ports/InFlightItems.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
describe('Product reads', () => {
  it('returns the product tree and shared subject content through one subject read', async () => {
    const area = await h.product.areas.create({
      customerId,
      productId,
      title: 'Area',
      by: 'ada',
      opId: randomUUID(),
    });
    await h.product.notes.add({
      customerId,
      opId: randomUUID(),
      by: 'ada',
      subject: { kind: 'area', id: area.id },
      body: 'A new thought',
    });
    const tree = await request(h.app)
      .get('/api/product/tree')
      .set(person)
      .query({ customerId, productId });
    expect(tree.status, JSON.stringify(tree.body)).toBe(200);
    const parsed = productTreeSchema.parse(tree.body.data);
    expect(parsed.areas[0]).toMatchObject({ id: area.id, newNotes: 1 });
    const detail = await request(h.app)
      .get(`/api/product/subjects/area/${area.id}`)
      .set(person)
      .query({ customerId });
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(productSubjectPageSchema.parse(detail.body.data).notes[0]?.body).toBe('A new thought');
    const wrong = await request(h.app)
      .get('/api/product/tree')
      .set(person)
      .query({ customerId: randomUUID(), productId });
    expect(wrong.status).toBe(404);
  });
  it('keeps content readable and identifies an unavailable activity source', async () => {
    vi.spyOn(getInFlightItems(), 'of').mockRejectedValue(new Error('read unavailable'));
    const detail = await request(h.app)
      .get(`/api/product/subjects/product/${productId}`)
      .set(person)
      .query({ customerId });
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      activityUnavailable: true,
      subject: { name: 'Test Product' },
      notes: [],
      activity: { needsYou: 0 },
    });
  });
  it('offers only this customer’s real destinations and excludes unknown subjects', async () => {
    const res = await request(h.app)
      .get('/api/product/destinations')
      .set(person)
      .query({ customerId });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'product', id: productId }),
        expect.objectContaining({ kind: 'project', id: projectId }),
      ]),
    );
    expect(
      (
        await request(h.app)
          .get(`/api/product/subjects/mystery/${productId}`)
          .set(person)
          .query({ customerId })
      ).status,
    ).toBe(404);
  });
});

it('delivers only a area’s linked outstanding intakes and clears them once they leave the live read', async () => {
  const area = await h.product.areas.create({
    customerId,
    productId,
    title: 'Await intake',
    by: 'ada',
    opId: randomUUID(),
  });
  const created = await request(h.app)
    .post('/api/work-items')
    .set(person)
    .send({
      clientId: TEST_IDS.clientId,
      customerId,
      kind: 'bug',
      projectIds: [projectId],
      title: 'Intake work',
      description: 'A bug',
      expected: 'Fixed',
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const workItemId = created.body.data.id as string;
  await h.product.links.replaceAreas({
    customerId,
    opId: randomUUID(),
    by: 'ada',
    workItemId,
    productId,
    projectId,
    areaIds: [area.id],
    baseVersion: 0,
  });
  const beforeIntake = await request(h.app)
    .get('/api/product/tree')
    .set(person)
    .query({ customerId, productId });
  expect(beforeIntake.status).toBe(200);
  const workDot = {
    id: workItemId,
    label: `${String(created.body.data.displayNumber)} Intake work`,
    href: `/work-items?item=${String(created.body.data.displayNumber)}`,
    state: 'queued',
  };
  expect(
    productTreeSchema.parse(beforeIntake.body.data).areas.find((f) => f.id === area.id)?.activity
      .dots,
  ).toEqual([workDot]);
  const row: InFlightIntakeItem = {
    type: 'intake',
    id: randomUUID(),
    workItemId,
    number: 1,
    station: 'intake',
    state: 'yours',
    status: 'submitted',
    since: '2026-11-11T10:00:00Z',
    enteredAt: '2026-11-11T10:00:00Z',
    questionsWaiting: 0,
    proposes: 1,
    href: '/work-items/B-1/intake/1',
  };
  const live = vi
    .spyOn(getInFlightItems(), 'of')
    .mockResolvedValue([
      row,
      { ...row, id: randomUUID(), workItemId: randomUUID(), href: '/work-items/B-2/intake/1' },
    ]);
  const tree = await request(h.app)
    .get('/api/product/tree')
    .set(person)
    .query({ customerId, productId });
  expect(tree.status).toBe(200);
  expect(
    productTreeSchema.parse(tree.body.data).areas.find((f) => f.id === area.id)?.activity.intakes,
  ).toEqual([row]);
  const path = `/api/product/subjects/area/${area.id}`;
  const detail = await request(h.app).get(path).set(person).query({ customerId });
  expect(detail.status).toBe(200);
  expect(productSubjectPageSchema.parse(detail.body.data).activity.intakes).toEqual([row]);
  expect(productSubjectPageSchema.parse(detail.body.data).activity.dots).toEqual([
    { ...workDot, state: 'yours', href: row.href },
  ]);
  live.mockResolvedValue([]);
  const resolved = await request(h.app).get(path).set(person).query({ customerId });
  expect(productSubjectPageSchema.parse(resolved.body.data).activity.intakes).toEqual([]);
  expect(productSubjectPageSchema.parse(resolved.body.data).activity.dots).toEqual([workDot]);
});
