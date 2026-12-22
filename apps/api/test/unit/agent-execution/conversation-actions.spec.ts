import { randomUUID } from 'node:crypto';
import type { SessionEventBody } from '@rogo/api-schemas';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  captureConversationMessage,
  conversationCaptureDestinations,
  undoConversationAct,
} from '../../../src/agent-execution/core/conversations/acts.js';
import {
  registerAgentSessionLog,
  resetAgentSessionLog,
} from '../../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  type IConversationAccess,
  registerConversationAccess,
  resetConversationAccess,
} from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import {
  registerSessionHost,
  resetSessionHost,
  type SessionHost,
} from '../../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  type CatalogTool,
  registerToolset,
  resetToolsets,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { personCardAct } from '../../../src/platform/features/agent-interface/person-card-act.js';
import type { PersonViaConversation } from '../../../src/shared/core/domain/actor.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const conv: ConversationView = {
  id: randomUUID(),
  purpose: 'assist',
  type: 'feature',
  ref: {},
  customerId: randomUUID(),
  openedBy: 'ada',
  state: 'open',
  sessionKey: 'assist:test',
  live: false,
};
let log: FakeAgentSessionLog;
const canWrite = vi.fn(),
  canCallTool = vi.fn(),
  offeredTools = vi.fn();
const undo = vi.fn(),
  perform = vi.fn();
const tool: CatalogTool = {
  name: 'note_add',
  description: 'Add a note',
  inputShape: {},
  effect: 'act',
  callers: 'any',
  card: true,
  run: vi.fn(),
  capture: {
    destinations: (customerId) =>
      Promise.resolve([
        { label: 'Note on checkout', args: { customerId, subjectId: 'feature' }, textArg: 'body' },
      ]),
  },
  act: {
    reversible: true,
    decide: () => Promise.resolve({ decision: 'alone', reason: 'Reversible' }),
    request: vi.fn(),
    perform,
    undo,
  },
};
async function append(body: SessionEventBody) {
  return log.append(conv.sessionKey, {
    ...body,
    id: randomUUID(),
    turnId: 'turn',
    ts: new Date().toISOString(),
  });
}
beforeEach(() => {
  log = new FakeAgentSessionLog(createInMemoryStore());
  registerAgentSessionLog(log);
  canWrite.mockResolvedValue({ ok: true });
  canCallTool.mockResolvedValue({ ok: true });
  offeredTools.mockResolvedValue([{ toolset: 'rogo-work', tool: 'note_add' }]);
  registerConversationAccess({
    canWrite,
    canCallTool,
    offeredTools,
  } as unknown as IConversationAccess);
  registerSessionHost({
    emit: async (key, body) => {
      await log.append(key, {
        ...body,
        id: randomUUID(),
        turnId: 'person',
        ts: new Date().toISOString(),
      });
    },
  } as SessionHost);
  registerToolset({
    id: 'rogo-work',
    tools: [tool],
    errorOf: () => ({ code: 'FAILED', status: 500, message: 'Failed' }),
  });
  perform.mockResolvedValue({
    result: { id: 'note' },
    undo: { tool: 'note_add', args: { baseVersion: 2 } },
    preview: { before: '', after: 'Body' },
  });
  undo.mockResolvedValue({ id: 'inverse' });
});
afterEach(() => {
  resetToolsets();
  resetSessionHost();
  resetAgentSessionLog();
  resetConversationAccess();
  vi.clearAllMocks();
});
it('Undo replays the stored inverse as the person, uses a distinct retry-stable opId, and records history once', async () => {
  const source = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'original',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Added note',
    undo: {
      tool: 'note_add',
      args: { customerId: conv.customerId, baseVersion: 2, opId: 'original-op' },
    },
  });
  const input = { refId: source.id, seq: source.seq };
  await undoConversationAct(conv, 'ada', input, EVERYONE);
  await undoConversationAct(conv, 'ada', input, EVERYONE);
  expect(undo).toHaveBeenCalledTimes(1);
  expect(undo.mock.calls[0]?.[0]).toMatchObject({
    kind: 'person_via_model',
    way: 'conversation',
    sub: 'ada',
    conversationId: conv.id,
  });
  expect(undo.mock.calls[0]?.[1]).toMatchObject({ baseVersion: 2, customerId: conv.customerId });
  expect(undo.mock.calls[0]?.[1].opId).not.toBe('original-op');
  expect(
    (await log.readSince(conv.sessionKey, 0)).filter((e) => e.kind === 'act.completed'),
  ).toHaveLength(2);
});
it('rejects a forged source, another transcript, or a revoked tool permission before executing', async () => {
  const source = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'original',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Added',
    undo: { tool: 'note_add', args: {} },
  });
  await expect(
    undoConversationAct(conv, 'ada', { refId: 'forged', seq: source.seq }, EVERYONE),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(
    undoConversationAct(
      { ...conv, sessionKey: 'another' },
      'ada',
      {
        refId: source.id,
        seq: source.seq,
      },
      EVERYONE,
    ),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  canCallTool.mockResolvedValue({ ok: false, code: 'FORBIDDEN', says: 'Denied' });
  await expect(
    undoConversationAct(conv, 'ada', { refId: source.id, seq: source.seq }, EVERYONE),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(undo).not.toHaveBeenCalled();
});
it('keeps stale inverse failures retryable without writing a successful history row', async () => {
  const source = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'original',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Added',
    undo: { tool: 'note_add', args: { baseVersion: 2 } },
  });
  undo.mockRejectedValueOnce(Object.assign(new Error('Changed'), { code: 'STALE' }));
  await expect(
    undoConversationAct(conv, 'ada', { refId: source.id, seq: source.seq }, EVERYONE),
  ).rejects.toMatchObject({ code: 'STALE' });
  expect(await log.readSince(conv.sessionKey, source.seq)).toEqual([]);
  await undoConversationAct(conv, 'ada', { refId: source.id, seq: source.seq }, EVERYONE);
  expect(undo.mock.calls[0]?.[1].opId).toBe(undo.mock.calls[1]?.[1].opId);
});
it.each([
  'owner.text',
  'agent.text',
] as const)('captures a stored %s through an opaque current destination, without accepting replacement text', async (kind) => {
  const source = await append(
    kind === 'owner.text'
      ? { kind, actor: 'owner', text: 'Keep this exact message' }
      : { kind, actor: 'agent', refId: 'text', state: 'done', text: 'Keep this exact message' },
  );
  const choices = await conversationCaptureDestinations(conv, 'ada', EVERYONE);
  expect(choices).toEqual([{ id: expect.any(String), label: 'Note on checkout' }]);
  expect(choices[0]?.id).not.toContain('feature');
  await captureConversationMessage(
    conv,
    'ada',
    {
      refId: source.id,
      seq: source.seq,
      destinationId: choices[0]?.id ?? '',
    },
    EVERYONE,
  );
  expect(perform.mock.calls[0]?.[1]).toMatchObject({
    body: 'Keep this exact message',
    customerId: conv.customerId,
    subjectId: 'feature',
  });
  expect((await log.readSince(conv.sessionKey, source.seq))[0]).toMatchObject({
    kind: 'act.completed',
    undo: { tool: 'note_add' },
  });
});
it('capture refuses removed destinations, nontext rows and read-only people', async () => {
  const source = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'row',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Added',
  });
  await expect(
    captureConversationMessage(
      conv,
      'ada',
      {
        refId: source.id,
        seq: source.seq,
        destinationId: 'forged',
      },
      EVERYONE,
    ),
  ).rejects.toMatchObject({ code: 'NOT_CAPTUREABLE' });
  const text = await append({ kind: 'owner.text', actor: 'owner', text: 'hello' });
  await expect(
    captureConversationMessage(
      conv,
      'ada',
      {
        refId: text.id,
        seq: text.seq,
        destinationId: 'removed',
      },
      EVERYONE,
    ),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  canWrite.mockResolvedValue({ ok: false, code: 'FORBIDDEN', says: 'Read only' });
  await expect(conversationCaptureDestinations(conv, 'ada', EVERYONE)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(perform).not.toHaveBeenCalled();
});
it('allows a reversible alone person act, preserves approval default and rejects an unsafe alone definition', async () => {
  const by: PersonViaConversation = {
    kind: 'person_via_model',
    way: 'conversation',
    sub: 'ada',
    conversationId: conv.id,
    customerId: conv.customerId,
    model: null,
  };
  const run = vi.fn().mockResolvedValue({ result: 'done', undo: { tool: 'note_add', args: {} } });
  const definition = {
    name: 'note_add',
    input: z.object({ body: z.string() }),
    run,
    subjectOf: () => Promise.resolve({ kind: 'work_item' as const, id: randomUUID() }),
    describe: () => 'Add note',
  };
  const normal = personCardAct(definition);
  expect(await normal.catalog.decide(by, {}, EVERYONE)).toMatchObject({ decision: 'approval' });
  await expect(normal.catalog.perform(by, { body: 'a' }, EVERYONE)).rejects.toMatchObject({
    code: 'EDITOR_ONLY',
  });
  expect(() =>
    personCardAct({ ...definition, policy: { decision: 'alone', reason: 'safe' } }),
  ).toThrow('reversible:true');
  const safe = personCardAct({
    ...definition,
    reversible: true,
    policy: { decision: 'alone', reason: 'Undoable' },
  });
  expect(await safe.catalog.perform(by, { body: 'a' }, EVERYONE)).toMatchObject({ result: 'done' });
  expect(run).toHaveBeenCalledTimes(1);
});

it('requires current customer-scoped offered grants before a receipt replay and never substitutes it for a fresh subject check', async () => {
  const replay = vi.fn().mockResolvedValue({ output: { id: 'saved' } });
  const reversible = tool.act;
  if (reversible === undefined) throw new Error('Missing fixture act');
  registerToolset({
    id: 'rogo-work',
    tools: [{ ...tool, act: { ...reversible, replayUndo: replay } }],
    errorOf: () => ({ code: 'FAILED', status: 500, message: 'Failed' }),
  });
  const source = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'replay-source',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Saved',
    undo: { tool: 'note_add', args: { customerId: conv.customerId } },
  });
  const input = { refId: source.id, seq: source.seq };
  const foreign = await append({
    kind: 'act.completed',
    actor: 'system',
    refId: 'foreign-customer',
    toolset: 'rogo-work',
    tool: 'note_add',
    summary: 'Saved elsewhere',
    undo: { tool: 'note_add', args: { customerId: randomUUID() } },
  });
  await expect(
    undoConversationAct(conv, 'ada', { refId: foreign.id, seq: foreign.seq }, EVERYONE),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(replay).not.toHaveBeenCalled();
  offeredTools.mockResolvedValueOnce([]);
  await expect(undoConversationAct(conv, 'ada', input, EVERYONE)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(replay).not.toHaveBeenCalled();
  canCallTool.mockResolvedValue({ ok: false, code: 'NOT_FOUND', says: 'Deleted' });
  replay.mockResolvedValueOnce(null);
  await expect(undoConversationAct(conv, 'ada', input, EVERYONE)).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(undo).not.toHaveBeenCalled();
  canCallTool.mockClear();
  await undoConversationAct(conv, 'ada', input, EVERYONE);
  expect(canCallTool).not.toHaveBeenCalled();
  expect(undo).not.toHaveBeenCalled();
  expect(offeredTools.mock.calls.at(-1)?.[1]).toMatchObject({ customerId: conv.customerId });
});
