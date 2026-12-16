import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import {
  installProjectedInputUpdates,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
// The agent interface's gated tools for merge conflicts, drafts and preview leases over MCP, against
// the fakes (_plans/change-request-agent-interface.md 4.5, 4.6, 4.9, 4.10): every call answers
// `needs_approval` with a stored request and changes nothing; an approve (the person-only route)
// changes it exactly once, as the requesting System, with `decision: approval` on the act's line;
// a second approve is a no-op; a subject that moved since the request is STALE and nothing is
// done. A call that cannot be done now is refused at once and files no request.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  actToolResultSchema,
  type BaseConflictView,
  type CR_DRAFT_TOOL_INPUTS,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPreviewLeaseStore } from '../../src/change-requests/core/ports/PreviewLeaseStore.port.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { type ParkedMergeConflict, parkedMergeConflict } from '../_helpers/base-conflicts.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ada@example.com' };
const REASON = 'The operator asked me to sort this out.';
const OTHER_CR = '00000000-0000-4000-8000-00000000c0de';

type DraftTool = keyof typeof CR_DRAFT_TOOL_INPUTS;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

async function acquire(changeRequestId: string, workflowId: string): Promise<void> {
  await getPreviewLeaseStore().tryAcquire({
    changeRequestId,
    repositoryId: TEST_IDS.repositoryId,
    workflowId,
    max: 1,
  });
}

function git(): FakeGitService {
  return getGitService() as FakeGitService;
}

describe('the agent interface’s gated tools: merge conflicts, drafts, preview leases', () => {
  let h: TestHarness;
  let ops: Client;
  let opsId: string;
  const clients: Client[] = [];

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  async function call(name: DraftTool, args: Record<string, unknown>): Promise<ToolResult> {
    return (await ops.callTool({ name, arguments: { reason: REASON, ...args } })) as ToolResult;
  }

  // Answered `needs_approval`, with its request stored and pending.
  async function gated(name: DraftTool, args: Record<string, unknown>): Promise<string> {
    const result = await call(name, args);
    const body = json(result);
    expect(result.isError, JSON.stringify(body)).toBeFalsy();
    actToolResultSchema.parse(body);
    expect(body, JSON.stringify(body)).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: `${name} always needs a person's approval.`,
    });
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      status: 'pending',
      tool: name,
      requestedBy: `system:${opsId}`,
      reason: REASON,
    });
    return requestId;
  }

  // Refused at once: the error's code, and no request filed.
  async function refused(name: DraftTool, args: Record<string, unknown>): Promise<string> {
    const before = h.approvals.all().length;
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(h.approvals.all()).toHaveLength(before);
    return (json(result)['error'] as { code: string }).code;
  }

  async function approve(requestId: string): Promise<Record<string, unknown>> {
    const res = await request(h.app).post(`/api/agent-approvals/${requestId}/approve`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  }

  // Approved once: the request done; approved again: nothing changes.
  async function approveOnce(requestId: string): Promise<void> {
    expect(await approve(requestId)).toMatchObject({
      changed: true,
      request: { status: 'approved', result: { code: 'done' } },
    });
  }

  async function approveAgain(requestId: string): Promise<void> {
    expect(await approve(requestId)).toMatchObject({
      changed: false,
      request: { status: 'approved' },
    });
  }

  async function approveStale(requestId: string): Promise<void> {
    expect(await approve(requestId)).toMatchObject({
      changed: true,
      request: { status: 'failed', result: { code: 'stale' } },
    });
  }

  // The act's own line (`agent.action_taken`) for a tool.
  function actionsOf(tool: DraftTool) {
    return h.audit
      .ofType('agent.action_taken')
      .map((e) => e.payload as { tool: string; agent: Record<string, unknown> })
      .filter((p) => p.tool === tool);
  }

  function approvedLine(requestId: string): unknown {
    return expect.objectContaining({
      decision: 'approval',
      requestedBy: `system:${opsId}`,
      approvedBy: 'ada@example.com',
      requestId,
    });
  }

  const freed = () => projectedInputsOf(h.store, 'preview_available');

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    const system = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    opsId = system.id;
    ops = await connect('ops-client@clients');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  // ── resolve_conflict ──────────────────────────────────────────────────────

  describe('resolve_conflict', () => {
    let parked: ParkedMergeConflict;

    async function view(): Promise<BaseConflictView> {
      const res = await request(h.app)
        .get(`/api/change-requests/${parked.crId}/base-conflict`)
        .set(PERSON);
      expect(res.status).toBe(200);
      return res.body.data as BaseConflictView;
    }

    async function items() {
      const [picker, logo] = (await view()).items;
      if (picker === undefined || logo === undefined) throw new Error('no items');
      return { picker, logo };
    }

    // A person's decision, through the route.
    async function personDecides(itemId: string, body: Record<string, unknown>): Promise<void> {
      const res = await request(h.app)
        .post(`/api/change-requests/${parked.crId}/base-conflict/items/${itemId}/decision`)
        .set(PERSON)
        .send({ baseConflictId: parked.id, ...body });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }

    beforeEach(async () => {
      parked = await parkedMergeConflict(h);
    });

    it('decide: nothing until approved; approved, the conflict is decided once, by the System', async () => {
      const { logo } = await items();
      const args = {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'decide',
        itemId: logo.id,
        outcome: 'left',
      };
      const requestId = await gated('resolve_conflict', args);
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        baseConflictId: parked.id,
        targetSha: parked.tip,
        oursSha: parked.head,
        item: { id: logo.id, decision: null },
      });
      expect((await items()).logo.decision).toBeNull();

      await approveOnce(requestId);
      const decided = (await items()).logo.decision;
      expect(decided).toMatchObject({ outcome: 'left', by: `system:${opsId}` });
      expect(actionsOf('resolve_conflict').map((p) => p.agent)).toEqual([approvedLine(requestId)]);

      await approveAgain(requestId);
      expect((await items()).logo.decision).toEqual(decided);
      expect(actionsOf('resolve_conflict')).toHaveLength(1);
    });

    it('decide: stale when a person decided the conflict before the approve', async () => {
      const { logo } = await items();
      const requestId = await gated('resolve_conflict', {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'decide',
        itemId: logo.id,
        outcome: 'left',
      });
      await personDecides(logo.id, { outcome: 'right' });
      await approveStale(requestId);
      expect((await items()).logo.decision).toMatchObject({
        outcome: 'right',
        by: 'ada@example.com',
      });
      expect(actionsOf('resolve_conflict')).toHaveLength(0);
    });

    it('refused at once: a merge conflict that is not the open one, a conflict not in it, a decide without its item', async () => {
      const { logo } = await items();
      const base = { changeRequestId: parked.crId, action: 'decide', outcome: 'left' };
      expect(
        await refused('resolve_conflict', {
          ...base,
          baseConflictId: OTHER_CR,
          itemId: logo.id,
        }),
      ).toBe('BASE_CONFLICT_CHANGED');
      expect(
        await refused('resolve_conflict', { ...base, baseConflictId: parked.id, itemId: OTHER_CR }),
      ).toBe('NOT_FOUND');
      expect(await refused('resolve_conflict', { ...base, baseConflictId: parked.id })).toBe(
        'VALIDATION_FAILED',
      );
    });

    it('propose: a failed proposal is queued again once, on approve', async () => {
      await getBaseConflicts().claimProposal('api-1', 60_000);
      await getBaseConflicts().failProposal(parked.id, 'api-1', 'the model ran out of turns');
      const requestId = await gated('resolve_conflict', {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'propose',
      });
      expect((await view()).proposalState).toBe('failed');

      await approveOnce(requestId);
      expect(await view()).toMatchObject({ proposalState: 'queued', proposalError: null });
      await approveAgain(requestId);
      expect((await view()).proposalState).toBe('queued');
    });

    it('propose: stale when the proposal moved before the approve', async () => {
      await getBaseConflicts().claimProposal('api-1', 60_000);
      await getBaseConflicts().failProposal(parked.id, 'api-1', 'the model ran out of turns');
      const requestId = await gated('resolve_conflict', {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'propose',
      });
      await getBaseConflicts().requeueProposal(parked.id, null);
      await approveStale(requestId);
    });

    it('merge: nothing until approved; approved, merged and resumed once', async () => {
      const { picker, logo } = await items();
      await personDecides(picker.id, { outcome: 'edited', text: 'export const picker = 5;' });
      await personDecides(logo.id, { outcome: 'left' });
      const requestId = await gated('resolve_conflict', {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'merge',
      });
      expect(git().resolutions).toHaveLength(0);
      expect(await getBaseConflicts().get(parked.id)).toMatchObject({ status: 'open' });
      const resumes = () => projectedInputsOf(h.store, 'resume');
      const before = resumes().length;

      await approveOnce(requestId);
      expect(git().resolutions).toHaveLength(1);
      expect(await getBaseConflicts().get(parked.id)).toMatchObject({ status: 'resolved' });
      expect(resumes()).toHaveLength(before + 1);
      // The Resume's line carries the act's context; no second line.
      expect(
        h.audit
          .ofType('cr.control_requested')
          .map((e) => (e.payload as { agent?: unknown }).agent)
          .filter((a) => a !== undefined),
      ).toEqual([approvedLine(requestId)]);
      expect(actionsOf('resolve_conflict')).toHaveLength(0);

      await approveAgain(requestId);
      expect(git().resolutions).toHaveLength(1);
      expect(resumes()).toHaveLength(before + 1);
    });

    it('merge: stale when a decision changed before the approve', async () => {
      const { picker, logo } = await items();
      await personDecides(picker.id, { outcome: 'edited', text: 'export const picker = 5;' });
      await personDecides(logo.id, { outcome: 'left' });
      const requestId = await gated('resolve_conflict', {
        changeRequestId: parked.crId,
        baseConflictId: parked.id,
        action: 'merge',
      });
      await personDecides(picker.id, { outcome: 'edited', text: 'export const picker = 6;' });
      await approveStale(requestId);
      expect(git().resolutions).toHaveLength(0);
      expect(await getBaseConflicts().get(parked.id)).toMatchObject({ status: 'open' });
    });
  });

  // ── edit_draft ────────────────────────────────────────────────────────────

  describe('edit_draft', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Old title' })).id;
    });

    it('nothing until approved; approved, the title is edited once', async () => {
      const requestId = await gated('edit_draft', { changeRequestId: crId, title: 'New title' });
      expect(h.store.changeRequests.get(crId)?.title).toBe('Old title');

      await approveOnce(requestId);
      const edited = h.store.changeRequests.get(crId);
      expect(edited?.title).toBe('New title');
      expect(actionsOf('edit_draft').map((p) => p.agent)).toEqual([approvedLine(requestId)]);

      await approveAgain(requestId);
      expect(h.store.changeRequests.get(crId)?.updatedAt).toEqual(edited?.updatedAt);
      expect(actionsOf('edit_draft')).toHaveLength(1);
    });

    it('stale when the draft moved before the approve', async () => {
      const requestId = await gated('edit_draft', { changeRequestId: crId, title: 'New title' });
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, {
        ...row,
        title: 'Someone else’s title',
        updatedAt: new Date(row.updatedAt.getTime() + 1000),
      });
      await approveStale(requestId);
      expect(h.store.changeRequests.get(crId)?.title).toBe('Someone else’s title');
    });

    it('refused at once: a change request that is not a draft, an edit of nothing', async () => {
      await setCrFixtureStatus(h.store, crId, 'design');
      expect(await refused('edit_draft', { changeRequestId: crId, title: 'x' })).toBe(
        'CR_NOT_DRAFT',
      );
      expect(await refused('edit_draft', { changeRequestId: crId })).toBe('VALIDATION_FAILED');
    });
  });

  // ── set_areas ─────────────────────────────────────────────────────────────

  describe('set_areas', () => {
    let crId: string;
    const AREAS = [{ area: 'unmapped', role: 'primary', reason: 'the operator read the request' }];

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Classified', status: 'implementation' })).id;
    });

    it('nothing until approved; approved, the areas are set once — on a started change request too', async () => {
      const analyst = h.store.changeRequests.get(crId)?.metadata?.['areas'];
      expect(analyst).not.toEqual(AREAS);
      const requestId = await gated('set_areas', { changeRequestId: crId, areas: AREAS });
      expect(h.store.changeRequests.get(crId)?.metadata?.['areas']).toEqual(analyst);

      await approveOnce(requestId);
      const set = h.store.changeRequests.get(crId)?.metadata;
      // Intended change (15-functional-domain-gates, 15.4): the change request has a functional
      // area list, so the correction is its next revision, a person's; `metadata.areas` is the
      // projection (with each entry's status).
      expect(set?.['areas']).toEqual(AREAS.map((a) => ({ ...a, status: 'existing' })));
      expect(set?.['areasEditedBy']).toBe(`system:${opsId}`);
      expect(
        (await h.functionalAreaLists.history(crId)).map((r) => [r.revisedBy, r.actor]),
      ).toEqual([
        ['cr_intake', null],
        ['person', `system:${opsId}`],
      ]);
      expect(actionsOf('set_areas').map((p) => p.agent)).toEqual([approvedLine(requestId)]);

      await approveAgain(requestId);
      expect(h.store.changeRequests.get(crId)?.metadata?.['areasEditedAt']).toBe(
        set?.['areasEditedAt'],
      );
      expect(actionsOf('set_areas')).toHaveLength(1);
    });

    it('stale when its areas moved before the approve', async () => {
      const requestId = await gated('set_areas', { changeRequestId: crId, areas: AREAS });
      const other = [{ area: 'unmapped', role: 'touched', reason: 'a person' }];
      await getChangeRequestService().mergeMetadata(crId, { areas: other });
      await approveStale(requestId);
      expect(h.store.changeRequests.get(crId)?.metadata?.['areas']).toEqual(other);
    });

    it('refused at once: a change request intake never classified', async () => {
      const draft = await getChangeRequestService().create(
        { repositoryId: TEST_IDS.repositoryId, title: 'Unclassified', requirements: 'r' },
        'tester',
      );
      expect(await refused('set_areas', { changeRequestId: draft.id, areas: AREAS })).toBe(
        'CR_NOT_CLASSIFIED',
      );
    });
  });

  // ── delete_draft ──────────────────────────────────────────────────────────

  describe('delete_draft', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Delete me' })).id;
    });

    it('nothing until approved; approved, the draft is deleted once', async () => {
      const requestId = await gated('delete_draft', { changeRequestId: crId });
      expect(h.store.changeRequests.has(crId)).toBe(true);

      await approveOnce(requestId);
      expect(h.store.changeRequests.has(crId)).toBe(false);
      expect(actionsOf('delete_draft').map((p) => p.agent)).toEqual([approvedLine(requestId)]);

      await approveAgain(requestId);
      expect(actionsOf('delete_draft')).toHaveLength(1);
    });

    it('stale when the draft moved before the approve', async () => {
      const requestId = await gated('delete_draft', { changeRequestId: crId });
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, {
        ...row,
        updatedAt: new Date(row.updatedAt.getTime() + 1000),
      });
      await approveStale(requestId);
      expect(h.store.changeRequests.has(crId)).toBe(true);
    });

    it('refused at once: a started change request is cancelled, not deleted', async () => {
      await setCrFixtureStatus(h.store, crId, 'design');
      expect(await refused('delete_draft', { changeRequestId: crId })).toBe('CR_NOT_DRAFT');
      expect(h.store.changeRequests.has(crId)).toBe(true);
    });
  });

  // ── start_cr ──────────────────────────────────────────────────────────────

  describe('start_cr', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Start me' })).id;
    });

    it('nothing until approved; approved, it starts once, as the System', async () => {
      const requestId = await gated('start_cr', { changeRequestId: crId, anyway: true });
      expect(h.store.changeRequests.get(crId)).toMatchObject({ status: 'draft' });
      expect(h.store.changeRequests.get(crId)?.startedBy ?? null).toBeNull();

      await approveOnce(requestId);
      const started = h.store.changeRequests.get(crId);
      expect(started?.startedBy).toBe(`system:${opsId}`);
      expect(actionsOf('start_cr').map((p) => p.agent)).toEqual([approvedLine(requestId)]);

      await approveAgain(requestId);
      expect(actionsOf('start_cr')).toHaveLength(1);
      // Started, it is not offered for approval again.
      expect(await refused('start_cr', { changeRequestId: crId })).toBe('ALREADY_STARTED');
    });

    it('stale when the draft moved before the approve', async () => {
      const requestId = await gated('start_cr', { changeRequestId: crId });
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, {
        ...row,
        updatedAt: new Date(row.updatedAt.getTime() + 1000),
      });
      await approveStale(requestId);
      expect(h.store.changeRequests.get(crId)?.startedBy ?? null).toBeNull();
    });

    it('refused at once: a change request already started', async () => {
      await setCrFixtureStatus(h.store, crId, 'design');
      expect(await refused('start_cr', { changeRequestId: crId })).toBe('CR_NOT_STARTABLE');
    });
  });

  // ── release_preview_lease ─────────────────────────────────────────────────

  describe('release_preview_lease', () => {
    let crId: string;
    let waiterId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Previewed', status: 'implementation' })).id;
      await acquire(crId, `wf-${crId}`);
      waiterId = (await seedChangeRequest(h, { title: 'Waiting preview', status: 'final_review' }))
        .id;
      setProjectedControlFixture(h.store, waiterId, {
        status: 'final_review',
        stepIndex: 10,
        activityType: 'preview_deploy',
        park: { kind: 'preview_wait' },
      });
      await acquire(waiterId, `cr-${waiterId}`);
    });

    it('nothing until approved; approved, the lease is released and the waiter woken once', async () => {
      const requestId = await gated('release_preview_lease', { changeRequestId: crId });
      expect(await getPreviewLeaseStore().find(crId)).toMatchObject({ state: 'held' });
      expect(freed()).toHaveLength(0);

      await approveOnce(requestId);
      expect(await getPreviewLeaseStore().find(crId)).toBeNull();
      expect(freed()).toHaveLength(1);
      expect(freed()[0]).toMatchObject({ workflowId: `cr-${waiterId}`, update: 'crInput' });
      expect(actionsOf('release_preview_lease').map((p) => p.agent)).toEqual([
        approvedLine(requestId),
      ]);

      await approveAgain(requestId);
      expect(freed()).toHaveLength(1);
    });

    it('stale when the lease was given back and taken again before the approve', async () => {
      const requestId = await gated('release_preview_lease', { changeRequestId: crId });
      await getPreviewLeaseStore().release(crId);
      await acquire(crId, `wf-${crId}-again`);
      await approveStale(requestId);
      expect(await getPreviewLeaseStore().find(crId)).toMatchObject({
        workflowId: `wf-${crId}-again`,
      });
    });

    it('refused at once: a change request that holds no lease', async () => {
      await getPreviewLeaseStore().release(crId);
      expect(await refused('release_preview_lease', { changeRequestId: crId })).toBe('NOT_FOUND');
    });
  });
});
