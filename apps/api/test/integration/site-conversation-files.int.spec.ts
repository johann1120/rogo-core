import { randomUUID } from 'node:crypto';
import {
  siteConversationFilesReplySchema,
  siteFileReplySchema,
  siteFileSchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  getConversations,
  registerConversations,
} from '../../src/agent-execution/core/ports/Conversations.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import {
  getAttachments,
  messageFileOwner,
} from '../../src/work-tracking/core/ports/Attachments.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, siteDocuments, siteFolderFiles, TEST_IDS } from './_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const place = (product: string = productId) => `/site/v1/products/${product}`;
const keyOf = (id: string) => `assist:${id}`;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

type Headers = Record<string, string>;

interface SentEvent {
  type: string;
  id: string;
  [field: string]: unknown;
}

let fixture: SiteFixture | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function setup(): Promise<SiteFixture> {
  const f = await siteFixture();
  fixture = f;
  const assigned = await request(f.h.app).put('/api/activity-assignments').set(OPERATOR).send({
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: HOSTED_AGENT,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return f;
}

async function current(f: SiteFixture, headers: Headers): Promise<string> {
  const reply = await request(f.app).get(`${place()}/conversation`).set(headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return (reply.body as { data: { id: string } }).data.id;
}

async function upload(f: SiteFixture, headers: Headers, name: string, content: Buffer) {
  const type = name.endsWith('.png') ? 'image/png' : 'text/markdown';
  return request(f.app)
    .post(
      `${place()}/conversation/files?name=${encodeURIComponent(name)}&contentType=${encodeURIComponent(type)}`,
    )
    .set(headers)
    .set('content-type', 'application/octet-stream')
    .send(content);
}

async function uploaded(f: SiteFixture, headers: Headers, name = 'notes.md') {
  const reply = await upload(f, headers, name, Buffer.from(`# ${name}\n`));
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return siteFileReplySchema.parse(reply.body).data;
}

function send(f: SiteFixture, headers: Headers, id: string, body: Record<string, unknown>) {
  return request(f.app)
    .post(`${place()}/conversations/${id}/messages`)
    .set(headers)
    .send({ clientId: randomUUID(), text: 'Look at this', ...body });
}

async function eventsOf(f: SiteFixture, headers: Headers, id: string): Promise<SentEvent[]> {
  const reply = await request(f.app)
    .get(`${place()}/conversations/${id}/events?after=0`)
    .set(headers)
    .expect(200);
  return (reply.body as { data: { events: SentEvent[] } }).data.events;
}

async function messagesOf(f: SiteFixture, headers: Headers, id: string) {
  return (await eventsOf(f, headers, id)).filter((event) => event.type === 'message');
}

async function makeTool(id: string, sub: string) {
  const conversation = await getAskService().conversationOf(id);
  if (conversation === null) throw new Error('no conversation');
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: sub });
  const tool = mounted.toolsets
    .flatMap((server) => server.tools)
    .find((one) => one.name === 'site_make_file');
  if (tool === undefined) throw new Error('site_make_file not mounted');
  return (input: Record<string, unknown>) =>
    tool.handler(input, undefined as never) as Promise<{ key: string; version: number }>;
}

async function listed(f: SiteFixture, headers: Headers) {
  const reply = await request(f.app).get(`${place()}/conversation/files`).set(headers).expect(200);
  return siteConversationFilesReplySchema.parse(reply.body).data.files;
}

describe('site conversation files: in', () => {
  it('uploads, sends with a message, copies into the folder and names it in the turn', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const id = await current(f, ada.headers);
    const file = await uploaded(f, ada.headers);
    expect(siteFileSchema.parse(file)).toMatchObject({
      name: 'notes.md',
      contentType: 'text/markdown',
    });
    await send(f, ada.headers, id, { fileIds: [file.id] }).expect(202);

    await f.h.intake.sessions.untilOpen(keyOf(id));
    const sent = f.h.intake.sessions.given(keyOf(id)).at(-1);
    expect(sent).toContain('<files>');
    expect(sent).toContain(`- ${file.id.slice(0, 8)}-notes.md (notes.md)`);
    expect(siteFolderFiles).toEqual([
      {
        conversationId: id,
        name: `${file.id.slice(0, 8)}-notes.md`,
        content: Buffer.from('# notes.md\n'),
      },
    ]);
    const [message] = await messagesOf(f, ada.headers, id);
    expect(message?.['files']).toEqual([file]);

    const download = `${place()}/files/${file.id}`;
    const served = await request(f.app).get(download).set(ada.headers).buffer(true).expect(200);
    expect(served.headers['content-disposition']).toBe("attachment; filename*=UTF-8''notes.md");
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    await request(f.app).get(download).set(bob.headers).expect(404);
    await request(f.app)
      .get(`${place(f.otherProductId)}/files/${file.id}`)
      .set(ada.headers)
      .expect(404);
  });

  it('refuses a peer’s file in the same customer, before anything is echoed', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const id = await current(f, ada.headers);
    const theirs = await uploaded(f, bob.headers);
    await send(f, ada.headers, id, { fileIds: [theirs.id] }).expect(404);
    await send(f, ada.headers, id, { fileIds: [randomUUID()] }).expect(404);
    expect(await messagesOf(f, ada.headers, id)).toEqual([]);
    expect(await getAttachments().ownersOf(theirs.id)).toEqual([]);
  });

  it('accepts a file of a request the person reads, and refuses one they cannot read', async () => {
    const f = await setup();
    const owner = await f.person('olga@example.com', 'product_owner');
    const ada = await f.person('ada@example.com', 'requester', { kind: 'product', id: productId });
    const otherProject = randomUUID();
    const project = f.h.store.projects.get(projectId);
    if (!project) throw new Error('missing project');
    f.h.store.projects.set(otherProject, {
      ...project,
      id: otherProject,
      productId: f.otherProductId,
    });
    const filed = async (product: string, project: string) => {
      const made = await request(f.app)
        .post(`${place(product)}/requests?project=${project}`)
        .set(owner.headers)
        .send({
          opId: randomUUID(),
          kind: 'idea',
          title: 'Export',
          text: 'Export the list',
          projectId: project,
        });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const requestId = (made.body as { data: { id: string } }).data.id;
      const added = await request(f.app)
        .post(
          `${place(product)}/requests/${requestId}/files?project=${project}&name=screen.png&contentType=image/png`,
        )
        .set(owner.headers)
        .set('content-type', 'application/octet-stream')
        .send(Buffer.concat([PNG, Buffer.from(product)]));
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      return siteFileReplySchema.parse(added.body).data;
    };
    const readable = await filed(productId, projectId);
    const hidden = await filed(f.otherProductId, otherProject);
    const id = await current(f, ada.headers);
    await send(f, ada.headers, id, { fileIds: [hidden.id] }).expect(404);
    await request(f.app).get(`${place()}/files/${hidden.id}`).set(ada.headers).expect(404);
    await send(f, ada.headers, id, { fileIds: [readable.id] }).expect(202);
    const [message] = await messagesOf(f, ada.headers, id);
    expect((message?.['files'] as { id: string }[]).map((file) => file.id)).toEqual([readable.id]);
  });

  it('keeps nothing half-sent when the echo fails, and links once on the retry', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const file = await uploaded(f, ada.headers);
    const host = f.h.intake.sessions;
    const emit = host.emit.bind(host);
    let failures = 1;
    vi.spyOn(host, 'emit').mockImplementation((key, body) => {
      if (body.kind === 'owner.text' && failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('log down'));
      }
      return emit(key, body);
    });
    const body = { clientId: 'c-1', text: 'With a file', fileIds: [file.id] };
    expect((await send(f, ada.headers, id, body)).status).toBeGreaterThanOrEqual(500);
    expect(await messagesOf(f, ada.headers, id)).toEqual([]);
    await send(f, ada.headers, id, body).expect(202);
    expect(await messagesOf(f, ada.headers, id)).toHaveLength(1);
    expect(await getAttachments().ofOwner(messageFileOwner(id, file.id))).toHaveLength(1);
  });

  it('takes more files over a conversation’s life than one owner holds', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const files = [];
    for (let i = 0; i < 21; i += 1)
      files.push(await uploaded(f, ada.headers, `notes-${String(i)}.md`));
    for (const batch of [files.slice(0, 10), files.slice(10, 20), files.slice(20)])
      await send(f, ada.headers, id, { fileIds: batch.map((file) => file.id) }).expect(202);
    const shown = (await messagesOf(f, ada.headers, id)).flatMap(
      (message) => message['files'] as { id: string }[],
    );
    expect(shown.map((file) => file.id)).toEqual(files.map((file) => file.id));
    await send(f, ada.headers, id, { fileIds: [files[0]?.id] }).expect(202);
    await request(f.app)
      .get(`${place()}/files/${files[20]?.id ?? ''}`)
      .set(ada.headers)
      .expect(200);
  });
});

describe('site conversation files: out', () => {
  it('makes a file, its next version under the same key, and lists the latest with the older', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    const first = await make({ name: 'Plan', format: 'markdown', content: '# Plan\n' });
    expect(first.version).toBe(1);
    expect(await make({ name: 'Plan', format: 'markdown', content: '# Plan\n' })).toEqual(first);
    const second = await make({
      name: 'Plan',
      format: 'markdown',
      content: '# Plan v2\n',
      revises: first.key,
    });
    expect(second).toEqual({ key: first.key, version: 2 });
    const parallel = await Promise.all([
      make({ name: 'Plan', format: 'markdown', content: '# Plan v3\n', revises: first.key }),
      make({ name: 'Plan', format: 'markdown', content: '# Plan v4\n', revises: first.key }),
    ]);
    expect(parallel.map((made) => made.version).toSorted((a, b) => a - b)).toEqual([3, 4]);
    await expect(
      make({ name: 'Plan', format: 'markdown', content: 'x', revises: randomUUID() }),
    ).rejects.toThrow(/NOT_FOUND/);

    const answers = (await eventsOf(f, ada.headers, id)).filter(
      (event) => event['file'] !== undefined,
    );
    expect(answers.map((event) => (event['file'] as { version: number }).version)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(answers[0]).toMatchObject({
      type: 'answer',
      text: 'Plan',
      file: { key: first.key, name: 'Plan', format: 'markdown' },
    });
    const files = await listed(f, ada.headers);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ key: first.key, version: 4 });
    expect(files[0]?.versions.map((version) => version.version)).toEqual([3, 2, 1]);

    const latest = files[0]?.id ?? '';
    const served = await request(f.app)
      .get(`${place()}/files/${latest}`)
      .set(ada.headers)
      .buffer(true)
      .expect(200);
    expect(served.headers['content-type']).toContain('text/markdown');
    expect(served.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Plan.md");
    await request(f.app).get(`${place()}/files/${latest}`).set(bob.headers).expect(404);
    await request(f.app)
      .get(`${place(f.otherProductId)}/files/${latest}`)
      .set(ada.headers)
      .expect(404);
    expect(await listed(f, bob.headers)).toEqual([]);
  });

  it('refuses a bad CSV and a file over 1 MB', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    await expect(make({ name: 'Rows', format: 'csv', content: 'a,b\n1,2,3\n' })).rejects.toThrow(
      /row 2 has 3 columns/,
    );
    await expect(make({ name: 'Rows', format: 'csv', content: 'a,"b\n' })).rejects.toThrow(
      /never closed/,
    );
    await expect(
      make({ name: 'Big', format: 'markdown', content: 'x'.repeat(1024 * 1024 + 1) }),
    ).rejects.toThrow(/1 MB/);
    expect(
      await make({ name: 'Rows', format: 'csv', content: 'a,"b, c"\r\n1,"say ""hi"""\r\n' }),
    ).toMatchObject({
      version: 1,
    });
  });

  it('renders Word, PDF, a web page and Excel from the source, keyed by source and format', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    const source = '# Plan\n\n| Step | Owner |\n| --- | --- |\n| Build | Ada |\n';
    const asMarkdown = await make({ name: 'Plan', format: 'markdown', content: source });
    const asPdf = await make({ name: 'Plan', format: 'pdf', content: source });
    expect(asPdf.key).not.toBe(asMarkdown.key);
    expect(await make({ name: 'Plan', format: 'pdf', content: source })).toEqual(asPdf);
    const asWord = await make({ name: 'Plan', format: 'docx', content: source });
    const nextWord = await make({
      name: 'Plan',
      format: 'docx',
      content: `${source}| Ship | Ben |\n`,
      revises: asWord.key,
    });
    expect(nextWord).toEqual({ key: asWord.key, version: 2 });
    const page = await make({
      name: 'Plan',
      format: 'html',
      content: `${source}${'More. '.repeat(70_000)}\n`,
    });
    const sheet = await make({
      name: 'Rates',
      format: 'xlsx',
      content: 'Product,Rate\r\nSaver,4.1\r\n',
    });
    expect(siteDocuments.renderer.calls.map((call) => call.format)).toEqual([
      'pdf',
      'docx',
      'docx',
      'html',
      'xlsx',
    ]);

    const files = await listed(f, ada.headers);
    const byKey = new Map(files.map((file) => [file.key, file]));
    expect(byKey.get(asPdf.key)).toMatchObject({ format: 'pdf', version: 1 });
    expect(byKey.get(asWord.key)).toMatchObject({ format: 'docx', version: 2 });
    expect(byKey.get(page.key)?.format).toBe('html');
    expect(byKey.get(page.key)?.bytes).toBeGreaterThan(300 * 1024);
    for (const [key, type, name] of [
      [asPdf.key, 'application/pdf', 'Plan.pdf'],
      [
        asWord.key,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Plan.docx',
      ],
      [
        sheet.key,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Rates.xlsx',
      ],
    ] as const) {
      const served = await request(f.app)
        .get(`${place()}/files/${byKey.get(key)?.id ?? ''}`)
        .set(ada.headers)
        .buffer(true)
        .expect(200);
      expect(served.headers['content-type']).toContain(type);
      expect(served.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${name}`);
    }
  });

  it('refuses a bad table before rendering and uploads nothing when a render fails', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    await expect(make({ name: 'Rates', format: 'xlsx', content: 'a,b\n1,2,3\n' })).rejects.toThrow(
      /row 2 has 3 columns/,
    );
    expect(siteDocuments.renderer.calls).toEqual([]);
    const uploads = vi.spyOn(getAttachments(), 'uploadGenerated');
    siteDocuments.renderer.failNext('The pdf could not be made: no room');
    await expect(make({ name: 'Plan', format: 'pdf', content: '# Plan\n' })).rejects.toThrow(
      /INVALID: The pdf could not be made/,
    );
    expect(uploads).not.toHaveBeenCalled();
    expect(await listed(f, ada.headers)).toEqual([]);
    expect(await make({ name: 'Plan', format: 'pdf', content: '# Plan\n' })).toMatchObject({
      version: 1,
    });
  });

  it('leaves no linked file when the event cannot be written', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const make = await makeTool(id, siteSubject(f.site.id, ada.id));
    const real = getConversations();
    let failures = 1;
    registerConversations(
      new Proxy(real, {
        get(target, name, receiver) {
          if (name === 'emitPurposeEvent')
            return (key: string, event: string, payload: unknown) => {
              if (failures > 0) {
                failures -= 1;
                return Promise.reject(new Error('log down'));
              }
              return target.emitPurposeEvent(key, event, payload);
            };
          return Reflect.get(target, name, receiver) as unknown;
        },
      }),
    );
    const uploads = vi.spyOn(getAttachments(), 'upload');
    await expect(make({ name: 'Plan', format: 'markdown', content: '# Plan\n' })).rejects.toThrow(
      /UNAVAILABLE/,
    );
    const orphan = (await uploads.mock.results[0]?.value) as { id: string };
    expect(await getAttachments().ownersOf(orphan.id)).toEqual([]);
    expect(await make({ name: 'Plan', format: 'markdown', content: '# Plan\n' })).toMatchObject({
      version: 1,
    });
    expect(await listed(f, ada.headers)).toHaveLength(1);
  });
});
