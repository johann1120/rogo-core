import { randomUUID } from 'node:crypto';
import { EDITOR_TOOL_INPUTS } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { accessOf, offeredPermission } from '../../src/platform/core/agent-toolsets/tool-access.js';
import type { Role } from '../../src/shared/core/domain/permission.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { customerId, productId, projectId, repositoryId } = TEST_IDS;

afterEach(async () => {
  await closeEditors();
  resetAllPorts();
});

const codeMapped = (h: TestHarness) =>
  h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));

async function setup() {
  const h = buildTestApp();
  codeMapped(h);
  const editor = await editorOf(h, 'operator', { customerId });
  const create = async (args: Record<string, unknown>) => {
    const made = await editor.ok('work_item_create', {
      title: 'A piece of work',
      description: 'What it is.',
      projectIds: [projectId],
      ...args,
    });
    return String(made['id']);
  };
  const stored = (id: string) => h.workItems.items.get(id);
  return { h, editor, create, stored };
}

describe('work items: every field the form has', () => {
  it('creates an Epic in an Initiative with its reporter and areas, edits them, and keeps what an edit leaves out', async () => {
    const { editor, create, stored } = await setup();
    const area = { repositoryId, functionalAreaId: 'payments' };
    const initiative = await create({
      kind: 'initiative',
      projectIds: [],
      successMeasure: 'Half the calls',
      reporter: 'Jo',
    });
    expect(stored(initiative)).toMatchObject({ successMeasure: 'Half the calls', reporter: 'Jo' });
    const epic = await create({
      kind: 'epic',
      initiativeId: initiative,
      outOfScope: 'Printing',
      functionalAreas: [area],
    });
    expect(stored(epic)).toMatchObject({
      initiativeId: initiative,
      outOfScope: 'Printing',
      functionalAreas: [area],
    });
    await editor.ok('edit_work_item', {
      workItemId: epic,
      reporter: 'Sam',
      functionalAreas: [],
      reason: 'It moved.',
    });
    expect(stored(epic)).toMatchObject({
      reporter: 'Sam',
      functionalAreas: [],
      initiativeId: initiative,
      outOfScope: 'Printing',
    });
    await editor.ok('edit_work_item', { workItemId: epic, initiativeId: null, reason: 'Alone.' });
    expect(stored(epic)).toMatchObject({ initiativeId: null, reporter: 'Sam' });
  });

  it.each([
    { kind: 'bug', body: { expected: 'It loads.', severity: 'low' }, edit: { severity: 'high' } },
    { kind: 'request', body: { requestType: 'feature' }, edit: { requestType: 'chore' } },
    { kind: 'tech_debt', body: { cost: 'Slow', category: 'code' }, edit: { category: 'tests' } },
  ])('changes what a $kind’s form settles, and an edit without it keeps it', async (c) => {
    const { editor, create, stored } = await setup();
    const id = await create({ kind: c.kind, guidance: '1. Look', ...c.body });
    expect(stored(id)).toMatchObject({ ...c.body, guidance: '1. Look' });
    await editor.ok('edit_work_item', { workItemId: id, ...c.edit, reason: 'Wrong before.' });
    await editor.ok('edit_work_item', { workItemId: id, title: 'Renamed', reason: 'Clearer.' });
    expect(stored(id)).toMatchObject({ ...c.edit, title: 'Renamed', guidance: '1. Look' });
    const copy = await editor.ok('work_item_duplicate', {
      workItemId: id,
      edits: c.body,
      reason: 'Again.',
    });
    expect(JSON.stringify(copy)).toContain('is made from');
  });

  it('compares and maps a draft that is not filed yet', async () => {
    const { editor, create } = await setup();
    await create({ kind: 'request', title: 'Invoices as PDF' });
    const draft = { kind: 'request', title: 'PDF invoices', description: 'x' };
    const alike = await editor.ok('similar_work', { ...draft, projectIds: [projectId] });
    expect(alike).toMatchObject({ workItem: null, suggestions: [] });
    expect(String(alike['says'])).toContain('this draft');
    const areas = await editor.ok('areas_suggest', { ...draft, projectIds: [projectId] });
    expect(areas).toEqual({ suggestions: [] });
    await editor.refused('similar_work', {});
  });
});

const propose = async (editor: Awaited<ReturnType<typeof editorOf>>) => {
  const made = await editor.ok('work_item_propose', {
    kind: 'request',
    title: 'Propose me',
    description: 'From a chat.',
    rationale: 'Asked for.',
    key: `spec/${randomUUID()}`,
  });
  return String(made['id']);
};

describe('proposed work items', () => {
  it('accepts one into a project, and files it once', async () => {
    const { editor, stored } = await setup();
    const workProposalId = await propose(editor);
    expect(await editor.ok('work_item_proposal_read', { workProposalId })).toMatchObject({
      status: 'pending',
      draft: { title: 'Propose me' },
    });
    const filed = await editor.ok('work_item_proposal_accept', { workProposalId, projectId });
    const { id } = filed['workItem'] as { id: string };
    expect(stored(id)).toMatchObject({ title: 'Propose me', projectIds: [projectId] });
    expect(await editor.ok('work_item_proposal_file', { workProposalId })).toMatchObject({
      workItem: { id },
    });
  });

  it('declines one with a note, and reconsiders it', async () => {
    const { editor } = await setup();
    const workProposalId = await propose(editor);
    await editor.ok('work_item_proposal_decline', { workProposalId, note: 'Not now' });
    expect(await editor.ok('work_item_proposal_read', { workProposalId })).toMatchObject({
      status: 'declined',
      note: 'Not now',
    });
    await editor.ok('work_item_proposal_reconsider', { workProposalId });
    expect(await editor.ok('work_item_proposal_read', { workProposalId })).toMatchObject({
      status: 'pending',
    });
  });
});

describe('the Dispatcher, releases, questions and the map of open work', () => {
  it('sends a question to whoever asked for a work item, and reads it back', async () => {
    const { editor, create } = await setup();
    const workItemId = await create({ kind: 'request' });
    const sent = await editor.ok('forwarded_question_send', { workItemId, text: 'How often?' });
    expect(await editor.ok('forwarded_questions_read', { workItemId })).toMatchObject([
      { id: sent['id'], text: 'How often?', answer: null },
    ]);
  });

  it('turns the Dispatcher on and off', async () => {
    const { editor } = await setup();
    for (const acts of [true, false]) {
      await editor.ok('dispatch_settings_set', { acts });
      expect(await editor.ok('dispatch_report', {})).toMatchObject({ report: { acts } });
    }
  });

  it('refuses to release a change request that is not finished', async () => {
    const { h, editor } = await setup();
    const { id } = await seedChangeRequest(h);
    await editor.refused('dispatch_release', { changeRequestId: id });
  });

  it('records a customer release once', async () => {
    const { editor } = await setup();
    const commit = 'a'.repeat(40);
    (getGitService() as FakeGitService).recordCommit(repositoryId, commit);
    expect(await editor.ok('customer_release_record', { repositoryId, commit })).toMatchObject({
      repeated: false,
    });
    expect(await editor.ok('customer_release_record', { repositoryId, commit })).toMatchObject({
      repeated: true,
    });
    expect(await editor.ok('customer_releases_read', { repositoryId })).toMatchObject({
      releases: [{ commit, by: expect.stringContaining('operator') as string }],
    });
    await editor.refused('customer_release_record', { repositoryId, commit: 'b'.repeat(40) });
  });

  it('shows open work by repository, by area and of one work item, and the finished work', async () => {
    const { h, editor, create } = await setup();
    await seedChangeRequest(h);
    const workItemId = await create({ kind: 'request' });
    const map = await editor.ok('in_flight_areas', { repositoryId });
    expect(map).toHaveProperty('areas');
    await editor.ok('in_flight_areas', { of: 'area', repositoryId });
    expect(await editor.ok('in_flight_areas', { of: 'work_item', workItemId })).toMatchObject({
      workItemId,
    });
    expect(await editor.refused('in_flight_areas', { of: 'capability' })).toContain(
      'VALIDATION_FAILED',
    );
    await editor.refused('in_flight_areas', { of: 'capability', capabilityId: randomUUID() });
    expect(await editor.ok('in_flight_history', { productId })).toMatchObject({ items: [] });
  });
});

async function withPeople() {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const h = buildTestApp(people);
  codeMapped(h);
  const add = async (name: string, role: Role, customer: string) => {
    const person = await people.create({
      name,
      identities: [{ provider: 'auth0', subject: name }],
    });
    await people.give(person.id, role, { kind: 'customer', id: customer });
  };
  for (const role of ['viewer', 'requester', 'engineer'] as const)
    await add(role, role, customerId);
  await add('outsider', 'engineer', randomUUID());
  return h;
}

describe('a person without the permission', () => {
  const NARROWER = new Map<string, string>([
    ['work.edit', 'viewer'],
    ['cr.answer', 'viewer'],
    ['work.manage', 'requester'],
    ['work.control', 'requester'],
    ['cr.process', 'requester'],
    ['cr.approve', 'requester'],
    ['customer.admin', 'engineer'],
    ['rogo.admin', 'engineer'],
  ]);

  it('is never offered a tool that needs more than their role holds', async () => {
    const h = await withPeople();
    const editors = new Map<string, Awaited<ReturnType<typeof editorOf>>>();
    for (const role of new Set(NARROWER.values())) editors.set(role, await editorOf(h, role));
    let checked = 0;
    for (const name of Object.keys(EDITOR_TOOL_INPUTS)) {
      const access = accessOf('rogo-ops', name);
      const permission = access === undefined ? null : offeredPermission(access);
      if (permission === null) throw new Error(`${name} has no permission`);
      const editor = editors.get(NARROWER.get(permission) ?? '');
      if (editor === undefined) {
        expect(permission, name).toMatch(/\.view$/);
        continue;
      }
      expect(await editor.refused(name, {}), name).toContain('not found');
      checked += 1;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('reads nothing of a customer that is not theirs', async () => {
    const h = await withPeople();
    const operator = await editorOf(h, 'operator', { customerId });
    const outsider = await editorOf(h, 'outsider');
    const made = await operator.ok('work_item_create', {
      kind: 'request',
      title: 'Theirs',
      description: 'x',
      projectIds: [projectId],
    });
    const proposed = await operator.ok('work_item_propose', {
      kind: 'request',
      title: 'Theirs',
      description: 'x',
      rationale: 'x',
      key: 'spec/theirs',
    });
    const changeRequestId = (await seedChangeRequest(h)).id;
    const reads: [string, Record<string, unknown>][] = [
      ['forwarded_questions_read', { workItemId: made['id'] }],
      ['work_item_proposal_read', { workProposalId: proposed['id'] }],
      ['step_ins_list', { changeRequestId }],
      ['step_in_offer', { changeRequestId, activityRecordId: randomUUID() }],
      ['cr_tool_calls', { changeRequestId, activityRecordId: randomUUID() }],
      ['cr_review_evidence', { changeRequestId, activityRecordId: randomUUID() }],
      ['cr_step_files', { changeRequestId, stepKey: 'step-1/cycle-1' }],
      ['redo_history', { changeRequestId }],
      ['customer_releases_read', { repositoryId }],
      ['in_flight_areas', { repositoryId }],
      ['in_flight_history', { productId }],
      ['area_sync_status', { productId }],
    ];
    for (const [name, args] of reads) {
      expect(await outsider.refused(name, args), name).toContain('NOT_FOUND');
    }
  });
});
