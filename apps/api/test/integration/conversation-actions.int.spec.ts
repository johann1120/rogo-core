import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  getConversationAccess,
  registerConversationAccess,
} from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import {
  type CatalogTool,
  registerToolset,
} from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let h: TestHarness;
let id: string;
let key: string;
const undo = vi.fn(),
  perform = vi.fn();
beforeEach(async () => {
  h = buildTestApp();
  id = randomUUID();
  key = `assist:${id}`;
  await getConversationStore().create({
    id,
    purpose: 'assist',
    type: 'feature',
    ref: {},
    customerId: TEST_IDS.customerId,
    openedBy: 'tester',
    activityType: null,
    agentId: null,
    sessionKey: key,
  });
  const original = getConversationAccess();
  registerConversationAccess({
    ...original,
    canRead: () => Promise.resolve({ ok: true }),
    canWrite: () => Promise.resolve({ ok: true }),
    canCallTool: () => Promise.resolve({ ok: true }),
    offeredTools: () => Promise.resolve([{ toolset: 'rogo-work', tool: 'note_add' }]),
  });
  const tool: CatalogTool = {
    name: 'note_add',
    description: 'Capture a note',
    effect: 'act',
    callers: 'any',
    card: true,
    inputShape: {},
    run: vi.fn(),
    capture: {
      destinations: () =>
        Promise.resolve([
          { label: 'Note on feature', args: { customerId: TEST_IDS.customerId }, textArg: 'body' },
        ]),
    },
    act: {
      reversible: true,
      decide: () => Promise.resolve({ decision: 'alone', reason: 'Undoable' }),
      request: vi.fn(),
      perform,
      undo,
    },
  };
  registerToolset({
    id: 'rogo-work',
    tools: [tool],
    errorOf: () => ({ code: 'FAILED', status: 500, message: 'Failed' }),
  });
  perform.mockResolvedValue({ result: 'saved', undo: { tool: 'note_add', args: {} } });
  undo.mockResolvedValue('undone');
});
afterEach(() => {
  resetAllPorts();
  vi.clearAllMocks();
});
it('routes capture from stored transcript to named destination then exposes one persisted Undo', async () => {
  const event = await getAgentSessionLog().append(key, {
    id: randomUUID(),
    turnId: 'person',
    ts: new Date().toISOString(),
    kind: 'owner.text',
    actor: 'owner',
    text: 'Keep exactly this',
  });
  const destinations = await request(h.app)
    .get(`/api/conversations/${id}/capture-destinations`)
    .set('x-test-user', 'tester');
  expect(destinations.status).toBe(200);
  const destinationId = destinations.body.data[0].id as string;
  const capture = await request(h.app)
    .post(`/api/conversations/${id}/capture`)
    .set('x-test-user', 'tester')
    .send({ refId: event.id, seq: event.seq, destinationId, text: 'forged replacement' });
  expect(capture.status, JSON.stringify(capture.body)).toBe(200);
  expect(perform.mock.calls[0]?.[1]).toMatchObject({ body: 'Keep exactly this' });
  const action = (await getAgentSessionLog().readSince(key, event.seq)).find(
    (row) => row.kind === 'act.completed',
  );
  if (action?.kind !== 'act.completed') throw new Error('missing saved action');
  const source = { refId: action.refId, seq: action.seq };
  const done = await request(h.app)
    .post(`/api/conversations/${id}/acts/undo`)
    .set('x-test-user', 'tester')
    .send(source);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  const replay = await request(h.app)
    .post(`/api/conversations/${id}/acts/undo`)
    .set('x-test-user', 'tester')
    .send(source);
  expect(replay.body.data.already).toBe(true);
  expect(undo).toHaveBeenCalledTimes(1);
});
it('rejects invalid source bodies and fabricated references before calling a tool', async () => {
  const invalid = await request(h.app)
    .post(`/api/conversations/${id}/acts/undo`)
    .set('x-test-user', 'tester')
    .send({ tool: 'note_add', args: {} });
  expect(invalid.status).toBe(400);
  const missing = await request(h.app)
    .post(`/api/conversations/${id}/acts/undo`)
    .set('x-test-user', 'tester')
    .send({ refId: 'forged', seq: 1 });
  expect(missing.status).toBe(404);
  expect(undo).not.toHaveBeenCalled();
});
