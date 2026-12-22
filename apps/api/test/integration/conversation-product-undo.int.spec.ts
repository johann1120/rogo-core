import { randomUUID } from 'node:crypto';
import { PRODUCT_ACT_INPUTS, type SessionEvent } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { getConversations } from '../../src/agent-execution/core/ports/Conversations.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getIdeaService } from '../../src/product/core/ideas/IdeaService.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const ADA = 'auth0|ada';
let h: TestHarness;
let id: string;
let key: string;
let grants: FakeGrants;
type Act = Extract<SessionEvent, { kind: 'act.completed' }>;
beforeEach(async () => {
  h = buildTestApp();
  id = randomUUID();
  key = `assist:${id}`;
  grants = new FakeGrants().grant(ADA, 'requester', TEST_IDS.customerId);
  registerGrants(grants);
  await getConversationStore().create({
    id,
    purpose: 'assist',
    type: 'project',
    ref: {
      kind: 'project',
      subjectId: TEST_IDS.projectId,
      projectId: TEST_IDS.projectId,
      sessionScope: 'customer',
    },
    customerId: TEST_IDS.customerId,
    openedBy: ADA,
    activityType: null,
    agentId: null,
    sessionKey: key,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
async function captured(): Promise<Act> {
  const log = getAgentSessionLog();
  const message = await log.append(key, {
    id: randomUUID(),
    turnId: 'person',
    ts: new Date().toISOString(),
    kind: 'owner.text',
    actor: 'owner',
    text: 'A captured idea with all its context',
  });
  const choices = await request(h.app)
    .get(`/api/conversations/${id}/capture-destinations`)
    .set('x-test-user', ADA);
  expect(choices.status, JSON.stringify(choices.body)).toBe(200);
  const choice = (choices.body.data as { id: string; label: string }[]).find((row) =>
    row.label.startsWith('Idea in '),
  );
  if (choice === undefined) throw new Error('No registered idea capture destination');
  const reply = await request(h.app)
    .post(`/api/conversations/${id}/capture`)
    .set('x-test-user', ADA)
    .send({ refId: message.id, seq: message.seq, destinationId: choice.id });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  const source = (await log.readSince(key, message.seq)).find(
    (event): event is Act => event.kind === 'act.completed',
  );
  if (source?.undo?.tool !== 'idea_delete')
    throw new Error('Capture did not persist a real idea_delete inverse');
  return source;
}
function undo(source: Act, by = ADA) {
  return request(h.app)
    .post(`/api/conversations/${id}/acts/undo`)
    .set('x-test-user', by)
    .send({ refId: source.refId, seq: source.seq });
}
async function inverseHistory(source: Act) {
  return (await getAgentSessionLog().readSince(key, source.seq)).filter(
    (event): event is Act => event.kind === 'act.completed' && event.undoOf === source.refId,
  );
}
it('acknowledges a recorded idea deletion after a lost reply before trying to resolve the deleted owner', async () => {
  const source = await captured();
  const remove = vi.spyOn(getIdeaService(), 'delete');
  const first = await undo(source);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(h.product.memory.state.ideas.size).toBe(0);
  const conv = await getConversations().find(id);
  if (conv === null) throw new Error('Missing conversation');
  const ordinary = await getConversationAccess().canCallTool(
    { kind: 'person', sub: ADA },
    conv,
    { toolset: 'product', tool: 'idea_delete' },
    { ...source.undo?.args, opId: first.body.data.refId },
  );
  expect(ordinary).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  const retry = await undo(source);
  expect(retry.status, JSON.stringify(retry.body)).toBe(200);
  expect(retry.body.data.already).toBe(true);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(await inverseHistory(source)).toHaveLength(1);
});
it('recovers a committed deletion after history emit fails, through the real receipt-first service', async () => {
  const source = await captured();
  const remove = vi.spyOn(getIdeaService(), 'delete');
  vi.spyOn(getSessionHost(), 'emit').mockRejectedValueOnce(new Error('History write lost'));
  const lost = await undo(source);
  expect(lost.status).toBe(500);
  expect(h.product.memory.state.ideas.size).toBe(0);
  expect(await inverseHistory(source)).toEqual([]);
  const receipts = h.product.memory.state.receipts.size;
  const recovered = await undo(source);
  expect(recovered.status, JSON.stringify(recovered.body)).toBe(200);
  expect(h.product.memory.state.ideas.size).toBe(0);
  expect(h.product.memory.state.receipts.size).toBe(receipts);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(await inverseHistory(source)).toHaveLength(1);
});
it('refuses recovery after the person loses current grants and does not write misleading history', async () => {
  const source = await captured();
  vi.spyOn(getSessionHost(), 'emit').mockRejectedValueOnce(new Error('History write lost'));
  expect((await undo(source)).status).toBe(500);
  const remove = vi.spyOn(getIdeaService(), 'delete');
  grants.revokeAll(ADA);
  const denied = await undo(source);
  expect(denied.status).toBe(404);
  expect(remove).not.toHaveBeenCalled();
  expect(await inverseHistory(source)).toEqual([]);
});
it('binds a replay to the exact saved inverse payload even after its owner was deleted', async () => {
  const source = await captured();
  vi.spyOn(getSessionHost(), 'emit').mockRejectedValueOnce(new Error('History write lost'));
  expect((await undo(source)).status).toBe(500);
  const forged = await getAgentSessionLog().append(key, {
    id: randomUUID(),
    turnId: 'system',
    ts: new Date().toISOString(),
    kind: 'act.completed',
    actor: 'system',
    refId: source.refId,
    toolset: source.toolset,
    tool: source.tool,
    summary: source.summary,
    undo: { tool: 'idea_delete', args: { ...source.undo?.args, baseVersion: 99 } },
  });
  if (forged.kind !== 'act.completed') throw new Error('Wrong fixture event');
  const reply = await undo(forged);
  expect(reply.status, JSON.stringify(reply.body)).toBe(409);
  expect(reply.body.error.code).toBe('OP_MISMATCH');
  expect(await inverseHistory(source)).toEqual([]);
  expect(h.product.memory.state.ideas.size).toBe(0);
});
it('never treats a different actor’s grant as permission to replay the original actor’s receipt', async () => {
  const source = await captured();
  vi.spyOn(getSessionHost(), 'emit').mockRejectedValueOnce(new Error('History write lost'));
  expect((await undo(source)).status).toBe(500);
  grants.grant('auth0|grace', 'requester', TEST_IDS.customerId);
  const reply = await undo(source, 'auth0|grace');
  expect(reply.status, JSON.stringify(reply.body)).toBe(409);
  expect(reply.body.error.code).toBe('OP_MISMATCH');
  expect(await inverseHistory(source)).toEqual([]);
});
it('requires the saved Undo authorization intent as well as a matching deletion receipt', async () => {
  const source = await captured();
  const args = PRODUCT_ACT_INPUTS.idea_delete.parse({
    ...source.undo?.args,
    opId: `undo:${sha256(source.refId)}`,
  });
  await getIdeaService().delete({ ...args, id: args.ideaId, by: ADA }, EVERYONE);
  expect(h.product.memory.state.ideas.size).toBe(0);
  const replay = await undo(source);
  expect(replay.status, JSON.stringify(replay.body)).toBe(404);
  expect(await inverseHistory(source)).toEqual([]);
});
