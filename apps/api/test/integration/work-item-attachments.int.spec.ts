// A work item's attached files through its routes, over the fakes
// (_plans/target-chat-and-attachments.md, 2.4, 2.6): a save links the ids it sends and every
// `![name](attachment:<id>)` its text names, a save that sends none keeps what the work item has
// and adds its text's images, a file of another customer refuses the save on `attachmentIds`
// with nothing kept, a delete unlinks every file, and a work item read or saved alone carries
// `attachmentIds`. Change request intake reads them through `WorkItemReader`.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { person } from '../../src/shared/core/domain/actor.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ops@example.com' };
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

async function ofItem(id: string): Promise<string[]> {
  const files = await getAttachments().ofOwner({ kind: 'work_item', id });
  return files.map((f) => f.id);
}

interface Saved {
  id: string;
  updatedAt: string;
  attachmentIds: string[];
}

describe('a work item’s files', () => {
  let h: TestHarness;
  let clientId: string;
  let customerId: string;
  let projectId: string;

  beforeEach(() => {
    h = buildTestApp();
    clientId = first(h.store.clients.keys());
    customerId = first(h.store.customers.keys());
    projectId = first(h.store.projects.keys());
  });

  afterEach(() => {
    resetAllPorts();
  });

  const bug = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'bug',
    clientId,
    customerId,
    title: 'Login fails',
    description: 'It 500s',
    expected: 'It logs in',
    projectIds: [projectId],
    ...overrides,
  });

  async function aFile(customer = customerId, filename = 'shot.png'): Promise<string> {
    const file = await getAttachments().upload(person('ops@example.com'), {
      customerId: customer,
      filename,
      contentType: 'image/png',
      content: PNG,
    });
    return file.id;
  }

  async function create(body: Record<string, unknown>): Promise<Saved> {
    const res = await request(h.app).post('/api/work-items').set(PERSON).send(body);
    expect(res.status).toBe(201);
    return (res.body as { data: Saved }).data;
  }

  const patch = (item: Saved, body: Record<string, unknown>) =>
    request(h.app)
      .patch(`/api/work-items/${item.id}`)
      .set(PERSON)
      .send({ ...body, updatedAt: item.updatedAt });

  it('links the ids a create sends and the images its text names', async () => {
    const sent = await aFile();
    const named = await aFile(customerId, 'named.png');
    const item = await create(
      bug({ attachmentIds: [sent], description: `It 500s\n\n![named](attachment:${named})` }),
    );
    expect(item.attachmentIds).toEqual([sent, named]);
    expect(await ofItem(item.id)).toEqual([sent, named]);

    const read = await request(h.app)
      .get(`/api/work-items/${item.id}`)
      .query({ customerId })
      .set(PERSON);
    expect((read.body as { data: Saved }).data.attachmentIds).toEqual([sent, named]);
  });

  it('a save that sends none keeps the files and adds its text’s images', async () => {
    const a = await aFile();
    const item = await create(bug({ attachmentIds: [a] }));
    const b = await aFile(customerId, 'b.png');
    const res = await patch(item, bug({ description: `![b](attachment:${b})` }));
    expect(res.status).toBe(200);
    expect((res.body as { data: Saved }).data.attachmentIds).toEqual([a, b]);
  });

  it('a save that sends ids keeps exactly those and its text’s images', async () => {
    const [a, b] = [await aFile(), await aFile(customerId, 'b.png')];
    const item = await create(bug({ attachmentIds: [a, b] }));
    const res = await patch(item, bug({ attachmentIds: [b] }));
    expect((res.body as { data: Saved }).data.attachmentIds).toEqual([b]);
    expect((await getAttachments().get(a))?.unreferencedSince).not.toBeNull();
  });

  it('refuses a file of another customer on attachmentIds, keeping nothing', async () => {
    const theirs = await aFile('00000000-0000-4000-8000-00000000bb01');
    const res = await request(h.app)
      .post('/api/work-items')
      .set(PERSON)
      .send(bug({ title: 'Refused', attachmentIds: [theirs] }));
    expect(res.status).toBe(422);
    expect(
      (res.body as { error: { details: { problems: { field: string }[] } } }).error.details
        .problems,
    ).toEqual([expect.objectContaining({ field: 'attachmentIds' })]);
    expect([...h.workItems.items.values()].some((item) => item.title === 'Refused')).toBe(false);
  });

  it('unlinks every file when the work item is deleted', async () => {
    const a = await aFile();
    const item = await create(bug({ attachmentIds: [a] }));
    const res = await request(h.app)
      .delete(`/api/work-items/${item.id}`)
      .query({ customerId })
      .set(PERSON);
    expect(res.status).toBe(204);
    expect(await ofItem(item.id)).toEqual([]);
  });

  it('intake reads the files through WorkItemReader', async () => {
    const a = await aFile();
    const item = await create(bug({ attachmentIds: [a] }));
    const read = await getWorkItemReader().get(customerId, item.id, EVERYONE);
    expect(read?.attachments).toEqual([
      expect.objectContaining({ id: a, filename: 'shot.png', contentType: 'image/png' }),
    ]);
  });
});
