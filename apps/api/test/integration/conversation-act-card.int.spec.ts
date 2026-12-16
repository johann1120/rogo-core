import {
  installProjectedInputUpdates,
  installProjectedScenario,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
// An act through a conversation, end to end on the in-memory harness
// (_plans/mvp-rework/11-rogo-toolsets.md, A2–A3; 12-authorize-by-permissions.md, B5): the real
// `rogo-cr` toolset mounted on a hosted session (`RecordingSessionHost.call`, by wire name), the
// real act mechanism and approval service, the conversation's card routes.
//
//   A2  an act files one request — `requestedBy` `via:<conversationId>:<sub>`, the stored `via`
//       (the conversation and the model) — shows its card (`approval.requested`) and waits,
//       `waitingOn: approval`; a click approves, the executor acts as the person through the model,
//       the audit's `agent.via.model` is the session's; reject; STALE; a call the HTTP interface
//       refuses (a closed CR, a draft's pause) files nothing and shows no card; a repeat while
//       pending is the same request, after a decision a new one
//   A3  the click is the conversation's own route: another conversation's request is not found
//       here; a person without the grant is refused 403 and the card stays open; `approval.decided`
//       is emitted once per request, by the service's observer, for a click, the approval page and
//       a recovered execution alike; a late click after the wait's cap lands, and the model's next
//       turn carries the outcome
//   B5  `GET …/access` says per act whether this person may click its card
//
// The purpose is a stand-in with an act allow-list (11's `cr_assist`, A4, is the real one).

import { randomUUID } from 'node:crypto';

import type { SessionEventBody } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { findConversationCallers } from '../../src/agent-execution/core/ports/ConversationCallers.port.js';
import {
  type PurposeAccess,
  registerConversationPurpose,
} from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import {
  type ConversationView,
  getConversations,
} from '../../src/agent-execution/core/ports/Conversations.port.js';
import { featureOwner } from '../../src/change-requests/core/domain/run-owner.js';
import type { CrStatus } from '../../src/change-requests/core/domain/workflow.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId } = TEST_IDS;
const PURPOSE = 'test_assist';
const PREFIX = 'test-assist';
const DEV = { 'x-test-user': 'tester' };
const ENGINEER = 'auth0|engineer-1';
const VIEWER = 'auth0|viewer-1';
const MODEL = 'claude-sonnet-5-5';
const REASON = 'The person asked me to stop this change request.';

// 11's `cr_assist` rules (12's table): a Requester opens and writes, a Viewer of CRs reads.
const ACCESS: PurposeAccess = {
  open: 'work.edit',
  read: 'cr.view',
  write: 'work.edit',
  join: 'cr.view',
  others: null,
};

const ACTS = ['cancel_cr', 'pause_cr'].map((tool) => ({ toolset: 'rogo-cr', tool }));

let h: TestHarness;
let toolsets: ConversationToolsetsService;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

// A change request started through the routes, its row forced to `status` (as
// `agent-interface-tickets.int.spec.ts` does).
async function started(status: CrStatus = 'design'): Promise<string> {
  const created = await request(h.app).post('/api/dev/change-requests').set(DEV).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'act through a card',
    requirements: 'r',
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.data.id as string;
  const res = await request(h.app).post(`/api/change-requests/${id}/start`).set(DEV);
  expect(res.status).toBe(202);
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, { ...cr, status });
  installProjectedScenario(h.store, id);
  h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status,
    definitionHash: h.store.crDefinitions.get(id)?.hash,
  });
  return id;
}

// A conversation of the stand-in purpose, its session open with the toolsets mounted for `opener`.
async function conversationFor(
  opener: string,
  crId: string,
): Promise<{ id: string; key: string; view: ConversationView }> {
  const id = randomUUID();
  const key = `${PREFIX}:${id}`;
  await getConversationStore().create({
    id,
    purpose: PURPOSE,
    type: 'change_request',
    ref: { changeRequestId: crId },
    customerId,
    openedBy: opener,
    activityType: null,
    agentId: null,
    sessionKey: key,
  });
  const view = await getConversations().find(id);
  if (view === null) throw new Error('no conversation');
  const mounted = await toolsets.mount({ conversation: view, model: MODEL });
  await h.intake.sessions.open({
    key,
    owner: featureOwner(PREFIX, id, customerId),
    harness: 'claude_code',
    maxBudgetUsd: null,
    agentId: null,
    params: {
      cwd: '/fake/wt',
      initialPrompt: 'Help the person with this change request.',
      model: MODEL,
      permissionMode: 'default',
      authMode: 'none',
      toolsets: mounted.toolsets,
      allowedTools: mounted.allowedTools,
    },
  });
  return { id, key, view };
}

function emitted(key: string): SessionEventBody[] {
  return h.intake.sessions.emitted.filter((e) => e.key === key).map((e) => e.event);
}

const ofKind = <K extends SessionEventBody['kind']>(key: string, kind: K) =>
  emitted(key).filter((e): e is Extract<SessionEventBody, { kind: K }> => e.kind === kind);

// The card the act raised: waits until the handler has emitted it.
async function cardOf(key: string, count = 1): Promise<string> {
  for (let i = 0; i < 50; i += 1) {
    const cards = ofKind(key, 'approval.requested');
    if (cards.length >= count) return cards.at(-1)?.requestId ?? '';
    await settle();
  }
  throw new Error(`no card in ${key}`);
}

const click = (convId: string, requestId: string, decision: 'approve' | 'reject', as: string) =>
  request(h.app)
    .post(`/api/conversations/${convId}/approvals/${requestId}/${decision}`)
    .set({ 'x-test-user': as });

function controlAgents() {
  return h.audit
    .ofType('cr.control_requested')
    .map((e) => (e.payload as { agent?: Record<string, unknown> }).agent);
}

beforeEach(() => {
  h = buildTestApp();
  installProjectedInputUpdates(h.store);
  registerGrants(
    new FakeGrants()
      .grant('tester', 'super_admin', '*')
      .grant(ENGINEER, 'engineer', customerId)
      .grant(VIEWER, 'viewer', customerId),
  );
  registerConversationPurpose({
    id: PURPOSE,
    keyPrefix: PREFIX,
    async find(id) {
      const row = await getConversationStore().get(id);
      if (row?.purpose !== PURPOSE || row.sessionKey === null) return null;
      return {
        id: row.id,
        purpose: row.purpose,
        type: row.type,
        ref: row.ref,
        customerId: row.customerId,
        openedBy: row.openedBy,
        state: row.state,
        sessionKey: row.sessionKey,
        live: h.intake.sessions.isOpen(row.sessionKey),
      };
    },
    access: ACCESS,
    toolsets: () => ACTS,
    turnText: (_conv, input) => Promise.resolve(input.text),
  });
  toolsets = new ConversationToolsetsService({
    access: getConversationAccess,
    callers: findConversationCallers,
    log: getAgentSessionLog,
    cardWaitMs: 5000,
  });
});

afterEach(() => {
  resetAllPorts();
});

describe('an act through a conversation (11 A2)', () => {
  it('files one request as the person through the model, shows its card, waits on it; a click approves and the act runs as them', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(key, 'mcp__rogo-cr__cancel_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    const requestId = await cardOf(key);

    const stored = await getApprovalService().get(requestId);
    expect(stored).toMatchObject({
      tool: 'cancel_cr',
      status: 'pending',
      requestedBy: `via:${id}:${ENGINEER}`,
      via: { conversationId: id, model: MODEL },
      reason: REASON,
    });
    const [card] = ofKind(key, 'approval.requested');
    expect(card).toMatchObject({
      refId: requestId,
      toolset: 'rogo-cr',
      tool: 'cancel_cr',
      toolSays: `Cancel change request ${crId}.`,
      reason: REASON,
      args: { changeRequestId: crId },
    });
    expect(card?.policy).not.toBe('');
    // Waiting shows as waiting, on the card.
    expect(ofKind(key, 'session.status')).toContainEqual(
      expect.objectContaining({
        status: 'waiting_owner',
        waitingOn: [{ kind: 'approval', refId: requestId }],
      }),
    );
    // Nothing done before the click.
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(false);

    const res = await click(id, requestId, 'approve', ENGINEER);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      changed: true,
      request: { status: 'approved', decidedBy: ENGINEER },
    });
    expect(await answer).toMatchObject({
      status: 'approved',
      requestId,
      says: "The person's decision: approved and done.",
      result: { code: 'done' },
    });
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(true);
    // The audit names the person through the conversation, the clicker and the session's model.
    expect(controlAgents()).toEqual([
      expect.objectContaining({
        tool: 'cancel_cr',
        decision: 'approval',
        requestedBy: `via:${id}:${ENGINEER}`,
        approvedBy: ENGINEER,
        requestId,
        via: { conversationId: id, model: MODEL },
      }),
    ]);
    await settle();
    // One `approval.decided`, from the service's observer; the wait ended.
    expect(ofKind(key, 'approval.decided')).toEqual([
      expect.objectContaining({
        refId: requestId,
        status: 'approved',
        decidedBy: ENGINEER,
        resultCode: 'done',
      }),
    ]);
    expect(ofKind(key, 'session.status').at(-1)).toMatchObject({ status: 'thinking' });
  });

  it('reject: nothing done, the model told so', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    const requestId = await cardOf(key);
    const res = await click(id, requestId, 'reject', ENGINEER);
    expect(res.body.data).toMatchObject({ request: { status: 'rejected' } });
    expect(await answer).toMatchObject({
      status: 'rejected',
      says: "The person's decision: rejected; nothing was done.",
    });
    expect(projectedInputsOf(h.store, 'pause')).toEqual([]);
    await settle();
    expect(ofKind(key, 'approval.decided')).toEqual([
      expect.objectContaining({ refId: requestId, status: 'rejected' }),
    ]);
  });

  it('STALE: the run moved before the click — failed, nothing done', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(key, 'mcp__rogo-cr__cancel_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    const requestId = await cardOf(key);
    const run = h.store.workflowRuns?.get(`cr-${crId}`);
    if (run === undefined) throw new Error('no run');
    h.store.workflowRuns?.set(`cr-${crId}`, { ...run, runId: `${run.runId}-restarted` });
    await click(id, requestId, 'approve', ENGINEER);
    expect(await answer).toMatchObject({ status: 'failed', result: { code: 'stale' } });
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(false);
  });

  it('a call the HTTP interface refuses files nothing and shows no card', async () => {
    // A closed change request cannot be controlled; a draft cannot be paused.
    for (const [status, tool] of [
      ['completed', 'cancel_cr'],
      ['draft', 'pause_cr'],
    ] as const) {
      const crId = await started(status);
      const { key } = await conversationFor(ENGINEER, crId);
      await expect(
        h.intake.sessions.call(key, `mcp__rogo-cr__${tool}`, {
          changeRequestId: crId,
          reason: REASON,
        }),
      ).rejects.toThrow(/CR_NOT_CONTROLLABLE/);
      expect(ofKind(key, 'approval.requested')).toEqual([]);
    }
    expect(h.approvals.all()).toEqual([]);
  });

  it('a repeat while pending is the same request (one card); after a decision, a new one', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const args = { changeRequestId: crId, reason: REASON };
    const first = h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', args);
    const requestId = await cardOf(key, 1);
    const second = h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', args);
    expect(await cardOf(key, 2)).toBe(requestId);
    expect(h.approvals.all()).toHaveLength(1);
    await click(id, requestId, 'reject', ENGINEER);
    expect(await first).toMatchObject({ status: 'rejected', requestId });
    expect(await second).toMatchObject({ status: 'rejected', requestId });

    const third = h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', args);
    const again = await cardOf(key, 3);
    expect(again).not.toBe(requestId);
    expect(h.approvals.all()).toHaveLength(2);
    await click(id, again, 'reject', ENGINEER);
    await third;
  });
});

describe('the card’s click and its outcome (11 A3, 12 B5)', () => {
  it('a person without the grant is refused 403 and the card stays open for someone who has it', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(key, 'mcp__rogo-cr__cancel_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    const requestId = await cardOf(key);
    const refused = await click(id, requestId, 'approve', VIEWER);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: 'FORBIDDEN' });
    expect((await getApprovalService().get(requestId))?.status).toBe('pending');
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(false);
    // The Engineer's click is the approval.
    expect((await click(id, requestId, 'approve', ENGINEER)).status).toBe(200);
    expect(await answer).toMatchObject({ status: 'approved' });
  });

  it('`/access` says per act whether this person may click its card', async () => {
    const crId = await started();
    const { id } = await conversationFor(ENGINEER, crId);
    const engineer = await request(h.app)
      .get(`/api/conversations/${id}/access`)
      .set({ 'x-test-user': ENGINEER });
    expect(engineer.body.data).toMatchObject({
      tools: { 'rogo-cr.cancel_cr': true, 'rogo-cr.pause_cr': true },
      you: ENGINEER,
    });
    const viewer = await request(h.app)
      .get(`/api/conversations/${id}/access`)
      .set({ 'x-test-user': VIEWER });
    expect(viewer.body.data).toMatchObject({
      read: true,
      write: false,
      tools: { 'rogo-cr.cancel_cr': false, 'rogo-cr.pause_cr': false },
    });
  });

  it('another conversation’s request is not found here', async () => {
    const crId = await started();
    const mine = await conversationFor(ENGINEER, crId);
    const other = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(other.key, 'mcp__rogo-cr__pause_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    const requestId = await cardOf(other.key);
    const res = await click(mine.id, requestId, 'approve', ENGINEER);
    expect(res.status).toBe(404);
    await click(other.id, requestId, 'reject', ENGINEER);
    await answer;
  });

  it('past the wait’s cap: pending; a late click lands, and the next turn tells the model', async () => {
    toolsets = new ConversationToolsetsService({
      access: getConversationAccess,
      callers: findConversationCallers,
      log: getAgentSessionLog,
      cardWaitMs: 20,
    });
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = await h.intake.sessions.call(key, 'mcp__rogo-cr__cancel_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    expect(answer).toMatchObject({ status: 'needs_approval', pending: true });
    const requestId = (answer as { requestId: string }).requestId;
    // The wait ended without a decision: no longer waiting.
    expect(ofKind(key, 'session.status').at(-1)).toMatchObject({ status: 'thinking' });

    expect((await click(id, requestId, 'approve', ENGINEER)).status).toBe(200);
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(true);
    await settle();
    expect(ofKind(key, 'approval.decided')).toHaveLength(1);

    const sent = await request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set({ 'x-test-user': ENGINEER })
      .send({ text: 'Did it go through?' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    const text = h.intake.sessions.sent.findLast((s) => s.key === key)?.text ?? '';
    expect(text).toContain(
      `- Your request ${requestId} (Cancel change request ${crId}.) was approved and done.`,
    );
    expect(text.endsWith('Did it go through?')).toBe(true);

    // Told once: the turn after says nothing of it.
    await request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set({ 'x-test-user': ENGINEER })
      .send({ text: 'Thanks.' });
    expect(h.intake.sessions.sent.findLast((s) => s.key === key)?.text).toBe('Thanks.');
  });

  it('an outcome the tool already answered is not told again in the next turn', async () => {
    const crId = await started();
    const { id, key } = await conversationFor(ENGINEER, crId);
    const answer = h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', {
      changeRequestId: crId,
      reason: REASON,
    });
    await click(id, await cardOf(key), 'reject', ENGINEER);
    await answer;
    await request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set({ 'x-test-user': ENGINEER })
      .send({ text: 'OK.' });
    expect(h.intake.sessions.sent.findLast((s) => s.key === key)?.text).toBe('OK.');
  });

  it('decided on the standalone approval page, or by recovery: one `approval.decided` each', async () => {
    toolsets = new ConversationToolsetsService({
      access: getConversationAccess,
      callers: findConversationCallers,
      log: getAgentSessionLog,
      cardWaitMs: 10,
    });
    const crId = await started();
    const { key } = await conversationFor(ENGINEER, crId);
    const paged = (await h.intake.sessions.call(key, 'mcp__rogo-cr__pause_cr', {
      changeRequestId: crId,
      reason: REASON,
    })) as { requestId: string };
    const page = await request(h.app)
      .post(`/api/agent-approvals/${paged.requestId}/approve`)
      .set({ 'x-test-user': ENGINEER });
    expect(page.status).toBe(200);
    await settle();
    expect(ofKind(key, 'approval.decided').filter((e) => e.refId === paged.requestId)).toEqual([
      expect.objectContaining({ status: 'approved', decidedBy: ENGINEER }),
    ]);

    // An approved execution cut off before it acted: recovery runs it, the observer says so once.
    const crId2 = await started();
    const second = await conversationFor(ENGINEER, crId2);
    const recovered = (await h.intake.sessions.call(second.key, 'mcp__rogo-cr__cancel_cr', {
      changeRequestId: crId2,
      reason: REASON,
    })) as { requestId: string };
    await h.approvals.claim(recovered.requestId, {
      decidedBy: ENGINEER,
      executionId: randomUUID(),
      at: new Date(Date.now() - 60 * 60_000),
    });
    expect(await getApprovalService().recover()).toBe(1);
    await settle();
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId2}`),
    ).toBe(true);
    expect(
      ofKind(second.key, 'approval.decided').filter((e) => e.refId === recovered.requestId),
    ).toEqual([expect.objectContaining({ status: 'approved', decidedBy: ENGINEER })]);
    // The audit still names the model: it was stored on the request.
    expect(controlAgents().at(-1)).toMatchObject({
      requestId: recovered.requestId,
      via: { conversationId: second.id, model: MODEL },
    });
  });
});
