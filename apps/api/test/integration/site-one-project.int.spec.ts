import { randomUUID } from 'node:crypto';
import { siteCreatedRequestReplySchema, siteEventsReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

it('keeps one request and one creation event when the caller loses the first reply', async () => {
  const f = await siteFixture();
  f.h.store.projects.delete(f.siblingProjectId);
  const { headers } = await f.person('ada@example.com', 'requester');
  const http = request(f.app);
  const base = `/site/v1/products/${TEST_IDS.productId}`;
  const list = `${base}/requests`;
  const get = (path: string) => http.get(path).set(headers).expect(200);
  const events = `${base}/events?wait=0`;
  const { cursor } = siteEventsReplySchema.parse((await get(events)).body).data;
  expect((await get(`${list}/similar?text=Export`)).body).toEqual({ data: { similar: [] } });
  const body = {
    opId: randomUUID(),
    projectId: TEST_IDS.projectId,
    kind: 'request',
    title: 'Export',
    text: 'Export the list',
  };
  const create = () => http.post(list).set(headers).send(body).expect(201);
  const { id } = siteCreatedRequestReplySchema.parse((await create()).body).data;
  expect(siteCreatedRequestReplySchema.parse((await create()).body).data.id).toBe(id);
  const row = { id, title: body.title, text: body.text, kind: body.kind };
  expect((await get(list)).body).toMatchObject({ data: { requests: [row] } });
  const detail = `${list}/${id}`;
  expect((await get(detail)).body).toMatchObject({ data: { ...row, notes: [], files: [] } });
  expect((await get(`${detail}/workflow`)).body).toMatchObject({ data: { changes: [] } });
  expect((await get(`${detail}/questions`)).body).toMatchObject({ data: { questions: [] } });
  const page = await get(`${events}&after=${encodeURIComponent(cursor)}`);
  expect(
    siteEventsReplySchema
      .parse(page.body)
      .data.events.filter((event) => event.type === 'request.created'),
  ).toEqual([{ type: 'request.created', id }]);
  const outsider = await f.person('outsider@example.com');
  await http.get(detail).set(outsider.headers).expect(404);
});
