import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDevWorktree } from '../../src/agent-execution/core/dev-workspace/ensureDevWorktree.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { startChangeRequest } from '../../src/change-requests/core/pipeline/start-change-request.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrFolderExport } from '../../src/change-requests/core/ports/CrFolderExport.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { WorkItemEditsService } from '../../src/work-tracking/core/work-items/work-item-edits.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const READER = { 'x-test-user': 'reader' };
const OPERATOR = { 'x-test-user': 'operator' };

afterEach(resetAllPorts);

function filesUnder(tree: { files: Map<string, string> } | undefined, folder: string): string[] {
  return [...(tree?.files.keys() ?? [])]
    .filter((path) => path.startsWith(`${folder}/`))
    .map((path) => path.slice(folder.length + 1))
    .toSorted((a, b) => a.localeCompare(b));
}

async function started(h: TestHarness) {
  const seed = await seedChangeRequest(h, { requirements: '# Requirements\n\nNo files.' });
  await startChangeRequest(seed.id, { by: person('auth0|ops'), exempt: true, carried: [] });
  const cr = await getChangeRequestService().findById(seed.id);
  if (cr?.worktreePath == null || cr.featureBranchName === null) throw new Error('not started');
  return {
    cr,
    worktreePath: cr.worktreePath,
    branch: cr.featureBranchName,
    folder: crDocsDirRel(cr.crNumber, cr.slug),
  };
}

const INTAKE = [
  'areas',
  'constraints',
  'decisions',
  'facts',
  'open-questions',
  'requirements',
  'scope',
];
const FROM_STORE = [
  ...INTAKE.map((name) => `assessment/${name}.md`),
  'requirements.md',
  ...INTAKE.map((name) => `steps/request-intake/cycle-1/${name}.md`),
];

describe('the folder of a change request whose request has no files', () => {
  it('holds the same documents after a start, a rewrite and in a person’s worktree', async () => {
    const h = buildTestApp();
    const { cr, worktreePath, branch, folder } = await started(h);
    const own = () => h.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));
    expect(filesUnder(own(), folder)).toEqual(['requirements.md']);

    const written = await getCrFolderExport().materialize({
      changeRequestId: cr.id,
      worktreePath,
      crDocsDir: folder,
    });
    expect(written.map((path) => path.slice(folder.length + 1))).toEqual(FROM_STORE);

    expect(filesUnder(own(), folder)).toEqual(FROM_STORE);

    const theirs = await ensureDevWorktree(cr.repositoryId, cr.id, branch, 'ada', null);
    expect(filesUnder(h.store.worktreesByPath.get(theirs.path), folder)).toEqual(FROM_STORE);
  });
});

async function setup() {
  const people = new FakePeopleStore();
  const h = buildTestApp(people);
  const reader = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'reader' }],
  });
  await people.bootstrap(['operator']);
  await people.give(reader.id, 'requester', { kind: 'project', id: projectId });
  const project = h.store.projects.get(projectId);
  if (project === undefined) throw new Error('missing fixture');
  const hidden = randomUUID();
  h.store.projects.set(hidden, { ...project, id: hidden, name: 'Private project' });
  const itemWithFile = async (inProject: string) => {
    const uploaded = await request(h.app)
      .post('/api/attachments')
      .query({ customerId, filename: 'notes.txt', contentType: 'text/plain' })
      .set(OPERATOR)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('notes'))
      .expect(201);
    const fileId = uploaded.body.data.id as string;
    const item = await request(h.app)
      .post('/api/work-items')
      .set(OPERATOR)
      .send({
        kind: 'request',
        clientId,
        customerId,
        projectIds: [inProject],
        title: 'Owns a file',
        description: 'Keeps it.',
        attachmentIds: [fileId],
      })
      .expect(201);
    return { fileId, itemId: item.body.data.id as string };
  };
  return { h, visible: await itemWithFile(projectId), hidden: await itemWithFile(hidden) };
}

const calls = (h: TestHarness, on: { fileId: string; itemId: string }) => ({
  read: request(h.app).get(`/api/attachments/${on.fileId}`).query({ customerId }).set(READER),
  list: request(h.app)
    .get('/api/attachments')
    .query({ customerId, ownerKind: 'work_item', ownerId: on.itemId })
    .set(READER),
  remove: request(h.app).delete(`/api/attachments/${on.fileId}`).set(READER),
});

const statuses = async (h: TestHarness, on: { fileId: string; itemId: string }) => {
  const { read, list, remove } = calls(h, on);
  return {
    read: (await read).status,
    list: (await list).status,
    remove: (await remove).status,
  };
};

describe('who may read, list and remove a file', () => {
  it('a person reads and lists what their project owns, and nothing of a project they cannot see', async () => {
    const { h, visible, hidden } = await setup();
    expect(await statuses(h, visible)).toEqual({ read: 200, list: 200, remove: 409 });
    expect(await statuses(h, hidden)).toEqual({ read: 404, list: 404, remove: 404 });
  });
});

describe('an edit that leaves files out', () => {
  it('keeps them', async () => {
    const h = buildTestApp();
    const file = await getAttachments().upload(person('ops'), {
      customerId,
      filename: 'notes.txt',
      contentType: 'text/plain',
      content: Buffer.from('notes'),
    });
    const created = await request(h.app)
      .post('/api/work-items')
      .set(OPERATOR)
      .send({
        kind: 'request',
        clientId,
        customerId,
        projectIds: [projectId],
        title: 'Before',
        description: 'Keeps it.',
        attachmentIds: [file.id],
      })
      .expect(201);
    const { id, updatedAt } = created.body.data as { id: string; updatedAt: string };
    await new WorkItemEditsService().edit(customerId, id, { title: 'After' }, updatedAt, EVERYONE);
    const kept = await getAttachments().ofOwner({ kind: 'work_item', id });
    expect(kept.map((one) => one.id)).toEqual([file.id]);
  });
});
