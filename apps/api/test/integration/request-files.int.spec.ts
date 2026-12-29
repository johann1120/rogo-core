import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import type { Upstream } from '../../src/platform/features/mcp/editor/bridge.js';
import { fileTools } from '../../src/platform/features/mcp/editor/files/file-tools.js';
import { filesHere } from '../../src/platform/features/mcp/editor/files/person-files.js';
import { getPlanFilingService } from '../../src/product/core/work/PlanFilingService.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { fakeArchive } from '../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { cleanPlanFit, nativePlanFixture } from '../_helpers/native-plan.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const DAY = 24 * 60 * 60_000;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const folders: string[] = [];

afterEach(async () => {
  await closeEditors();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.useRealTimers();
  resetAllPorts();
});

function tempFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'rogo-files-'));
  folders.push(folder);
  return folder;
}

async function session(h: TestHarness, user = 'operator') {
  const { origin, headers, raw, ok, refused } = await editorOf(h, user, { customerId });
  const upstream: Upstream = {
    offered: new Set(),
    call: (name, args) => ok(name, args),
    request: (route, init) =>
      fetch(new URL(route, origin), {
        ...init,
        headers: { ...(init?.headers as Record<string, string> | undefined), ...headers },
      }),
  };
  const local = async (name: string, args: Record<string, unknown>) => {
    const tool = fileTools(filesHere).find((one) => one.name === name);
    if (tool === undefined) throw new Error(`no ${name}`);
    return JSON.parse(await tool.run({ customerId, ...args }, upstream)) as Record<string, unknown>;
  };
  const upload = async (filename = 'sample.html', text = '<h1>Sample</h1>') => {
    const { file } = await ok('file_upload', { filename, text, opId: randomUUID() });
    return (file as { id: string }).id;
  };
  const create = async (args: Record<string, unknown> = {}) => {
    const made = await ok('work_item_create', {
      kind: 'request',
      title: 'Build the page',
      description: 'As in the sample.',
      projectIds: [projectId],
      ...args,
    });
    return idOf(made);
  };
  const filesOf = async (workItemId: string) => {
    const { files } = await ok('file_list', { subjectKind: 'work_item', workItemId });
    return (files as { id: string }[]).map((file) => file.id);
  };
  return { raw, ok, refused, local, upload, create, filesOf };
}

function idOf(made: Record<string, unknown>): string {
  const found = /"(?:id|workItemId)":"([0-9a-f-]{36})"/.exec(JSON.stringify(made))?.[1];
  if (found === undefined) throw new Error(JSON.stringify(made));
  return found;
}

const stored = (
  content: Buffer,
  filename: string,
  contentType: string,
  customer: string = customerId,
) =>
  getAttachments().upload(person('operator'), {
    customerId: customer,
    filename,
    contentType,
    content,
  });

const readerCreates = (h: TestHarness, body: Record<string, unknown>) =>
  request(h.app)
    .post('/api/work-items')
    .set({ 'x-test-user': 'reader' })
    .send({
      kind: 'request',
      clientId,
      customerId,
      projectIds: [projectId],
      title: 'Take it',
      description: 'Mine now.',
      ...body,
    });

async function sweptAfter(days: number): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * DAY });
  await getAttachments().sweep();
  vi.useRealTimers();
}

const proposal = (fileId: string) => ({
  kind: 'request',
  title: 'Build the page',
  description: 'As in the sample.',
  rationale: 'Asked for in a chat.',
  key: 'spec/page',
  attachmentIds: [fileId],
});
const decide = (h: TestHarness, id: string, how: string, body: Record<string, unknown> = {}) =>
  request(h.app)
    .post(`/api/work-item-proposals/${id}/${how}`)
    .set({ 'x-test-user': 'someone-else' })
    .send({ customerId, ...body });

async function planned(h: TestHarness, fileId: string) {
  const { text } = await nativePlanFixture(h, 'operator');
  h.product.planJudge.answer(cleanPlanFit());
  const planText = text.replace('Kind: request', `Kind: request\nFiles: \`${fileId}\``);
  const check = () =>
    getPlanFilingService().check(
      {
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        planPath: '_plans/files.md',
        planText,
      },
      EVERYONE,
    );
  return { check };
}

describe('a session attaches files to a request', () => {
  it('uploads a local file, creates the request with it, reads it and saves it back', async () => {
    const mcp = await session(buildTestApp());
    const folder = tempFolder();
    const sample = path.join(folder, 'sample.html');
    writeFileSync(sample, '<h1>Sample</h1>');
    const { file } = await mcp.local('file_upload', { path: sample });
    const { id } = file as { id: string };
    const item = await mcp.create({ attachmentIds: [id] });

    expect(await mcp.filesOf(item)).toEqual([id]);
    const explained = await mcp.ok('explain_work_item', { id: item });
    expect(JSON.stringify(explained['files'])).toContain(id);
    expect(await mcp.ok('file_read', { fileId: id })).toMatchObject({ text: '<h1>Sample</h1>' });

    const saved = path.join(folder, 'back.html');
    await mcp.local('file_download', { fileId: id, path: saved });
    expect(readFileSync(saved, 'utf8')).toBe('<h1>Sample</h1>');
    await expect(mcp.local('file_download', { fileId: id, path: saved })).rejects.toMatchObject({
      code: 'EXISTS',
    });
  });

  it('moves a file between work items, takes it off, and deletes only what nothing holds', async () => {
    const mcp = await session(buildTestApp());
    const id = await mcp.upload();
    const from = await mcp.create({ attachmentIds: [id] });
    const to = await mcp.create({ title: 'Another' });
    await mcp.ok('attachment_move', {
      subjectKind: 'work_item',
      workItemId: from,
      toKind: 'work_item',
      toWorkItemId: to,
      fileId: id,
      opId: 'move',
    });
    expect(await mcp.filesOf(from)).toEqual([]);
    expect(await mcp.filesOf(to)).toEqual([id]);
    await mcp.refused('file_remove', { fileId: id, opId: 'too-soon' });
    await mcp.ok('attachment_remove', {
      subjectKind: 'work_item',
      workItemId: to,
      fileId: id,
      opId: 'off',
    });
    await mcp.ok('file_remove', { fileId: id, opId: 'gone' });
    await mcp.refused('file_read', { fileId: id });
  });

  it('refuses to take off a file the text still names', async () => {
    const mcp = await session(buildTestApp());
    const id = (await stored(PNG, 'shot.png', 'image/png')).id;
    const item = await mcp.create({ description: `See ![shot](attachment:${id})` });
    expect(await mcp.filesOf(item)).toEqual([id]);
    const said = await mcp.refused('attachment_remove', {
      subjectKind: 'work_item',
      workItemId: item,
      fileId: id,
      opId: 'off',
    });
    expect(said).toContain('still names this file');
    expect(await mcp.filesOf(item)).toEqual([id]);
  });

  it('answers a picture as a picture, and a zip by its list and one file of it', async () => {
    const mcp = await session(buildTestApp());
    const picture = await stored(PNG, 'shot.png', 'image/png');
    const shown = await mcp.raw('file_read', { fileId: picture.id });
    expect(shown.content).toContainEqual({
      type: 'image',
      data: PNG.toString('base64'),
      mimeType: 'image/png',
    });
    const zip = await stored(
      fakeArchive([{ path: 'src/index.html', content: '<p>In the zip</p>' }]),
      'app.zip',
      'application/zip',
    );
    expect(JSON.stringify(await mcp.ok('file_read', { fileId: zip.id }))).toContain(
      'src/index.html',
    );
    expect(await mcp.ok('file_read', { fileId: zip.id, path: 'src/index.html' })).toMatchObject({
      text: '<p>In the zip</p>',
    });
  });

  it('adds a file with an edit that names the full list', async () => {
    const mcp = await session(buildTestApp());
    const [first, second] = [await mcp.upload('one.md', 'One'), await mcp.upload('two.md', 'Two')];
    const item = await mcp.create({ attachmentIds: [first] });
    await mcp.ok('edit_work_item', {
      workItemId: item,
      attachmentIds: [first, second],
      reason: 'More',
    });
    expect(await mcp.filesOf(item)).toEqual([first, second]);
  });
});

describe('a file the person may not read', () => {
  it('of another customer is refused as an id, in the text and on every tool', async () => {
    const mcp = await session(buildTestApp());
    const foreign = await stored(Buffer.from('x'), 'x.txt', 'text/plain', randomUUID());
    const item = await mcp.create();
    await mcp.refused('file_read', { fileId: foreign.id });
    await mcp.refused('work_item_create', {
      kind: 'request',
      title: 'Take it',
      description: 'Mine now.',
      projectIds: [projectId],
      attachmentIds: [foreign.id],
    });
    await mcp.refused('attachment_add', {
      subjectKind: 'work_item',
      workItemId: item,
      fileId: foreign.id,
      opId: 'steal',
    });
    expect(await mcp.filesOf(item)).toEqual([]);
  });

  it('of a private chat or an unseen project is refused as an id and in the text', async () => {
    const people = new FakePeopleStore();
    const h = buildTestApp(people);
    const reader = await people.create({
      name: 'Reader',
      identities: [{ provider: 'auth0', subject: 'reader' }],
    });
    await people.bootstrap(['operator']);
    await people.give(reader.id, 'product_owner', { kind: 'project', id: projectId });
    const project = h.store.projects.get(projectId);
    if (project === undefined) throw new Error('missing fixture');
    const hidden = randomUUID();
    h.store.projects.set(hidden, { ...project, id: hidden, name: 'Private project' });

    const operator = await session(h);
    const unseen = await operator.upload();
    await operator.create({ attachmentIds: [unseen], projectIds: [hidden] });
    const chat = await stored(Buffer.from('private'), 'chat.txt', 'text/plain');
    await getAttachments().link(customerId, { kind: 'site_conversation', id: randomUUID() }, [
      chat.id,
    ]);

    for (const id of [unseen, chat.id]) {
      const byId = await readerCreates(h, { attachmentIds: [id] });
      const inText = await readerCreates(h, { description: `![x](attachment:${id})` });
      const plain = await readerCreates(h, {});
      expect([byId.status, inText.status]).toEqual([404, 422]);
      expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    }
  });
});

describe('a proposal holds its files', () => {
  it('past the day an upload is kept, until someone else accepts it', async () => {
    const h = buildTestApp();
    const mcp = await session(h);
    const id = await mcp.upload();
    const proposed = idOf(await mcp.ok('work_item_propose', proposal(id)));
    await sweptAfter(3);
    const accepted = await decide(h, proposed, 'accept', { projectId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const item = (accepted.body.data as { workItem: { id: string } }).workItem.id;
    expect(await mcp.filesOf(item)).toEqual([id]);
    const owners = await getAttachments().ownersOf(id);
    expect(owners.map((owner) => owner.kind)).toEqual(['work_item']);
  });

  it('lets go when it is declined, and takes them again when it is reconsidered in time', async () => {
    const h = buildTestApp();
    const mcp = await session(h);
    const id = await mcp.upload();
    const proposed = idOf(await mcp.ok('work_item_propose', proposal(id)));
    expect((await decide(h, proposed, 'decline', { note: 'Not now' })).status).toBe(200);
    expect(await getAttachments().ownersOf(id)).toEqual([]);
    expect((await decide(h, proposed, 'reconsider')).status).toBe(200);
    expect(await getAttachments().ownersOf(id)).toHaveLength(1);
    expect((await decide(h, proposed, 'decline', { note: 'No' })).status).toBe(200);
    await sweptAfter(3);
    const late = await decide(h, proposed, 'reconsider');
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('FILES_GONE');
  });
});

describe('a plan names files', () => {
  it('which its check holds for days and filing attaches, once', async () => {
    const h = buildTestApp();
    const mcp = await session(h);
    const id = await mcp.upload();
    const { check } = await planned(h, id);
    const checked = await check();
    expect(checked.errors).toEqual([]);
    expect(checked.checkId).not.toBeNull();
    await sweptAfter(3);
    const file = () =>
      getPlanFilingService().file(customerId, checked.checkId ?? '', 'operator', EVERYONE);
    const filed = await file();
    const attached = await Promise.all(filed.workItems.map((row) => mcp.filesOf(row.workItemId)));
    expect(attached.filter((files) => files.includes(id))).toHaveLength(1);
    const owners = await getAttachments().ownersOf(id);
    expect(owners.map((owner) => owner.kind)).toEqual(['work_item']);
    expect(await file()).toEqual({ ...filed, again: true });
  });

  it('which an unfiled check lets go after a month, and a new check then refuses', async () => {
    const h = buildTestApp();
    const mcp = await session(h);
    const id = await mcp.upload();
    const { check } = await planned(h, id);
    expect((await check()).errors).toEqual([]);
    await sweptAfter(31);
    expect(await getAttachments().ownersOf(id)).toEqual([]);
    await sweptAfter(33);
    const again = await check();
    expect(again.checkId).toBeNull();
    expect(JSON.stringify(again.errors)).toContain(id);
  });
});
