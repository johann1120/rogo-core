// code-harness-architecture B2 — the fake ACP agent speaks the wire the real
// SDK client end expects, over two in-process streams, and reaches Rogo's
// tools through the HTTP host exactly as dsh does. This is the seam every
// `AcpSession` spec (B3) stands on, so it is pinned on its own first.

import { Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';

import type {
  OwnerAnswer,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createFakeAcpAgent,
  type FakeProcess,
  type FakeScript,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';

/* eslint-disable sonarjs/deprecation, @typescript-eslint/no-deprecated -- `ClientSideConnection` is the SDK's class API, used here to drive the fake directly. */

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

type Client = acp.Client;
type SessionNotification = Parameters<Client['sessionUpdate']>[0];
type PermissionRequest = Parameters<Client['requestPermission']>[0];

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// A bare client end over the fake's streams: what AcpClient will do in B3.
function connect(
  proc: FakeProcess,
  policy: 'allow' | 'deny' = 'allow',
): { conn: acp.ClientSideConnection; updates: SessionNotification[]; asks: PermissionRequest[] } {
  const updates: SessionNotification[] = [];
  const asks: PermissionRequest[] = [];
  const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout));
  const conn = new acp.ClientSideConnection(
    (): Client => ({
      requestPermission: (params) => {
        asks.push(params);
        const kind = policy === 'allow' ? 'allow_once' : 'reject_once';
        const option = params.options.find((o) => o.kind === kind);
        return option === undefined
          ? { outcome: { outcome: 'cancelled' } }
          : { outcome: { outcome: 'selected', optionId: option.optionId } };
      },
      sessionUpdate: (params) => {
        updates.push(params);
      },
    }),
    stream,
  );
  return { conn, updates, asks };
}

function said(updates: SessionNotification[]): string {
  return updates
    .map((n) => n.update)
    .filter((u) => u.sessionUpdate === 'agent_message_chunk')
    .map((u) => (u.content.type === 'text' ? u.content.text : ''))
    .join('');
}

function tools(calls: Record<string, unknown>[], answer: (ids: string[]) => Promise<OwnerAnswer>) {
  return {
    serverName: 'rogo',
    tools: [
      {
        name: 'submit',
        description: 'gated submit',
        inputSchema: { answer: z.string() },
        handler: (input: Record<string, unknown>): Promise<unknown> => {
          calls.push(input);
          if (input['answer'] !== 'right') {
            return Promise.reject(new Error('GATE: answer must be exactly "right"'));
          }
          return Promise.resolve({ submitted: true });
        },
      },
      {
        name: 'ask_owner',
        description: 'asks',
        inputSchema: {},
        handler: (): Promise<OwnerAnswer> => answer(['q1']),
      },
    ],
  };
}

function bindings(answer: (ids: string[]) => Promise<OwnerAnswer>) {
  return {
    emitEvent: (_event: SessionEventBody): void => undefined,
    awaitOwnerAnswer: (_callId: string, ids: string[]) => answer(ids),
  };
}

const CWD = '/data/worktrees/cr-1';

describe('FakeAcpAgent over the SDK client end', () => {
  it('initializes with dsh-acp’s capability set and a model-only config option', async () => {
    const fake = createFakeAcpAgent({ script: [] });
    const { conn } = connect(fake.spawn());
    const init = await conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
    });
    expect(init.agentCapabilities?.loadSession).toBe(false);
    expect(init.agentCapabilities?.sessionCapabilities?.resume).toEqual({});
    const created = await conn.newSession({ cwd: CWD, mcpServers: [] });
    expect(created.configOptions?.map((o) => o.id)).toEqual(['model']);
    await expect(
      conn.setSessionConfigOption({
        sessionId: created.sessionId,
        configId: 'reasoning_effort',
        value: 'high',
      }),
    ).rejects.toThrow(/unknown config option/);
  });

  it('calls a client MCP tool over the HTTP host, sees the gate’s isError result, and retries', async () => {
    const calls: Record<string, unknown>[] = [];
    const hosted = host.register(
      tools(calls, () => Promise.resolve({ pending: false, answers: [] })),
      bindings(() => Promise.resolve({ pending: false, answers: [] })),
    );
    const script: FakeScript = [
      [
        { kind: 'mcpCall', tool: 'submit', args: { answer: 'wrong' } },
        { kind: 'mcpCall', tool: 'submit', args: { answer: 'right' } },
        { kind: 'text', text: 'DONE' },
        { kind: 'usage', used: 1234 },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const { conn, updates } = connect(fake.spawn());
    await conn.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    const { sessionId } = await conn.newSession({
      cwd: CWD,
      mcpServers: [
        {
          type: 'http',
          name: hosted.name,
          url: hosted.url,
          headers: [{ name: 'Authorization', value: `Bearer ${hosted.token}` }],
        },
      ],
    });
    const response = await conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] });
    expect(response.stopReason).toBe('end_turn');
    expect(calls).toEqual([{ answer: 'wrong' }, { answer: 'right' }]);
    const text = said(updates);
    expect(text).toContain('GATE: answer must be exactly "right"');
    expect(text).toContain('{"submitted":true}');
    expect(text).toContain('DONE');
    const statuses = updates
      .map((n) => n.update)
      .filter((u) => u.sessionUpdate === 'tool_call_update')
      .map((u) => u.status);
    expect(statuses).toEqual(['failed', 'completed']);
    expect(updates.some((n) => n.update.sessionUpdate === 'usage_update')).toBe(true);
    host.unregister(hosted);
  });

  it('asks for permission on a built-in tool, and a rejection fails the call and is said to the model', async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'bash', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'toolCall', title: 'bash', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const allowed = connect(fake.spawn(), 'allow');
    await allowed.conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
    });
    const { sessionId } = await allowed.conn.newSession({ cwd: CWD, mcpServers: [] });
    await allowed.conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'run' }] });
    expect(allowed.asks).toHaveLength(1);
    expect(said(allowed.updates)).toBe('');

    const fake2 = createFakeAcpAgent({ script: script.slice(1) }, fake.persisted);
    const denied = connect(fake2.spawn(), 'deny');
    await denied.conn.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    await denied.conn.resumeSession({ sessionId, cwd: CWD, mcpServers: [] });
    await denied.conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'run again' }] });
    expect(denied.asks).toHaveLength(1);
    expect(said(denied.updates)).toContain('rejected bash');
  });

  it('cancel ends the turn as cancelled, resume works at the same cwd and refuses another (DD10)', async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'bash', permission: true },
        { kind: 'text', text: 'never said' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'text', text: 'Blue' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const persisted = new Map<string, FakeSessionState>();
    const fake = createFakeAcpAgent({ script }, persisted);
    const proc = fake.spawn();
    const updates: SessionNotification[] = [];
    const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout));
    const conn: acp.ClientSideConnection = new acp.ClientSideConnection(
      (): Client => ({
        // Cancel while the ask is open: the turn must end `cancelled`.
        requestPermission: async (params) => {
          await conn.cancel({ sessionId: params.sessionId });
          return { outcome: { outcome: 'cancelled' } };
        },
        sessionUpdate: (params) => {
          updates.push(params);
        },
      }),
      stream,
    );
    await conn.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    const { sessionId } = await conn.newSession({ cwd: CWD, mcpServers: [] });
    const r = await conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'run' }] });
    expect(r.stopReason).toBe('cancelled');
    expect(said(updates)).toBe('');
    await conn.closeSession({ sessionId });
    proc.kill();

    const fake2 = createFakeAcpAgent({ script: script.slice(1) }, persisted);
    const again = connect(fake2.spawn());
    await again.conn.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    await expect(
      again.conn.resumeSession({ sessionId, cwd: `${CWD}-moved`, mcpServers: [] }),
    ).rejects.toThrow(/session cwd does not match/);
    await again.conn.resumeSession({ sessionId, cwd: CWD, mcpServers: [] });
    const r2 = await again.conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'colour?' }] });
    expect(r2.stopReason).toBe('end_turn');
    expect(said(again.updates)).toBe('Blue');
  });
});
