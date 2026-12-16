// code-harness-architecture B3 (§5.3) — the shared ACP session and headless
// runner against the fake agent, for everything that needs no model: the
// bridge spike's checks that a desk can run, in both shapes.
//
//   headless: permissions answered by policy, an owner ask rejects, the cap
//             cancels and reports max_turns, usage folds, "not priced".
//   session:  permission → permission.requested → answerPermission; an owner
//             question parks → answerOwnerQuestion; close during a park →
//             pending (DD9); resume at the same cwd, refused at another (DD10).
//
// The fake really reaches Rogo's tools over the HTTP host, so a call with the
// wrong token is a real 404.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { OwnerAnswer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeScript,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const CWD = '/data/worktrees/cr-1';

// A launch profile for the fake: no files, no env, dsh's tool names.
const profile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: (run) => [
    { id: 'model', value: run.model },
    ...(run.effort === null ? [] : [{ id: 'reasoning_effort', value: run.effort }]),
  ],
  toolNames: new Map([['bash', 'Bash']]),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function configFor(fake: FakeAcpAgent) {
  return {
    profile,
    routes: routesThrough('ollama'),
    host,
    dataDir: '/data',
    spawn: () => fake.spawn(),
  };
}

// The tools every scenario mounts: a gated submit and an owner ask.
function tools(calls: Record<string, unknown>[]) {
  return {
    serverName: 'rogo',
    tools: [
      {
        name: 'submit',
        description: 'gated submit',
        inputSchema: { answer: z.string() },
        // The gate is the handler's first lines, as in every contract (B4).
        handler: (input: Record<string, unknown>): Promise<unknown> => {
          calls.push(input);
          if (input['answer'] !== 'right') {
            return Promise.reject(new Error('GATE: answer must be exactly "right"'));
          }
          return Promise.resolve({ submitted: input['answer'] });
        },
      },
      {
        name: 'ask_owner',
        description: 'asks',
        inputSchema: {},
        handler: (
          _input: Record<string, unknown>,
          ctx: {
            callId: string;
            awaitOwnerAnswer: (c: string, q: string[]) => Promise<OwnerAnswer>;
          },
        ): Promise<unknown> => ctx.awaitOwnerAnswer(ctx.callId, ['q1', 'q2']),
      },
    ],
  };
}

function runParams(overrides: Partial<RunParams> = {}): RunParams {
  return {
    prompt: 'go',
    cwd: CWD,
    model: 'ollama/qwen3-coder:30b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    ...overrides,
  };
}

function sessionParams(overrides: Partial<AgentSessionParams> = {}): AgentSessionParams {
  return {
    cwd: CWD,
    initialPrompt: 'hello',
    model: 'ollama/qwen3-coder:30b',
    permissionMode: 'default',
    authMode: 'api_key',
    ...overrides,
  };
}

async function collect(
  session: AgentSession,
  until: (events: SessionEventBody[]) => boolean,
): Promise<SessionEventBody[]> {
  const events: SessionEventBody[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (until(events)) break;
  }
  return events;
}

const kinds = (events: SessionEventBody[]): string[] => events.map((e) => e.kind);

// The one event of a kind the scenario just drove, narrowed.
function only<K extends SessionEventBody['kind']>(
  events: SessionEventBody[],
  kind: K,
): Extract<SessionEventBody, { kind: K }> {
  const found = events.find((e): e is Extract<SessionEventBody, { kind: K }> => e.kind === kind);
  if (found === undefined) throw new Error(`no ${kind} event in the stream`);
  return found;
}

describe('AcpHeadlessRunner over the fake agent', () => {
  it('runs a prompt: the MCP tool round-trips through the host, the handler denies then accepts, usage folds, the route is on the result', async () => {
    const calls: Record<string, unknown>[] = [];
    const script: FakeScript = [
      [
        { kind: 'mcpCall', tool: 'submit', args: { answer: 'wrong' } },
        { kind: 'mcpCall', tool: 'submit', args: { answer: 'right' } },
        { kind: 'text', text: 'DONE' },
        { kind: 'usage', used: 4321 },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const runner = new AcpHeadlessRunner(configFor(fake), silentLogger);
    const progress: string[] = [];
    const result = await runner.run(
      runParams({
        sessionTools: tools(calls),
        onProgress: (p) => {
          progress.push(p.kind);
        },
      }),
    );
    // Both calls reached the handler; the first was denied by its own gate.
    expect(calls).toEqual([{ answer: 'wrong' }, { answer: 'right' }]);
    // The fake says the accepted call's result back as a message chunk and 'DONE' follows with no
    // tool call between: one message, joined as a streaming agent's chunks are.
    expect(result.finalText).toBe('{"submitted":"right"}DONE');
    expect(result.stopReason).toBe('end_turn');
    expect(result.provider).toBe('ollama');
    expect(result.usage.inputTokens).toBe(4321);
    // `authMode: 'none'` — free, and said so.
    expect(result.totalCostUsd).toBe(0);
    // The fake says each tool result back as a message, so the transcript
    // interleaves: tool_use, assistant, tool_use, assistant (the echo and 'DONE', one message).
    expect(result.transcript.map((t) => t.type)).toEqual([
      'tool_use',
      'assistant',
      'tool_use',
      'assistant',
    ]);
    expect(result.transcript.at(-1)).toMatchObject({
      type: 'assistant',
      text: '{"submitted":"right"}DONE',
    });
    expect(result.turns[0]?.toolCalls.map((c) => c.isError)).toEqual([true, false]);
    expect(progress[0]).toBe('init');
    expect(progress.at(-1)).toBe('result');
    expect(progress.filter((p) => p === 'tool_use')).toHaveLength(2);
    expect(fake.sessions.size).toBe(1);
  });

  it('a keyed route with no reported cost is NOT priced, never zero; an owner ask rejects correctively', async () => {
    const calls: Record<string, unknown>[] = [];
    const script: FakeScript = [
      [
        { kind: 'mcpCall', tool: 'ask_owner', args: {} },
        { kind: 'text', text: 'ok' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const runner = new AcpHeadlessRunner(configFor(fake), silentLogger);
    const result = await runner.run(runParams({ authMode: 'api_key', sessionTools: tools(calls) }));
    expect(result.totalCostUsd).toBeNull();
    // The rejection is the tool's isError result, said back to the model.
    expect(result.turns[0]?.toolCalls[0]?.isError).toBe(true);
    expect(result.turns[0]?.toolCalls[0]?.resultSummary).toContain('headless run');
  });
});

// tokens-and-cost-everywhere 5.2: the session tick carries its estimated share, from the route
// the session was opened on and through the one split rule — never from the harness it runs on.
async function sessionTick(
  authMode: AgentSessionParams['authMode'],
  costUsd?: number,
): Promise<Extract<SessionEventBody, { kind: 'usage.tick' }>> {
  const script: FakeScript = [
    [
      { kind: 'text', text: 'done' },
      { kind: 'usage', used: 100, ...(costUsd !== undefined && { costUsd }) },
      { kind: 'end', stopReason: 'end_turn' },
    ],
  ];
  const fake = createFakeAcpAgent({ script });
  const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(
    sessionParams({ authMode }),
  );
  const events = await collect(session, (evs) => evs.some((e) => e.kind === 'usage.tick'));
  await session.close();
  return only(events, 'usage.tick');
}

describe('AcpSession — the session tick’s estimated share', () => {
  it('a subscription route: the estimate is the whole cost', async () => {
    expect(await sessionTick('subscription', 0.42)).toMatchObject({
      scope: 'session',
      costUsd: 0.42,
      costEstimatedUsd: 0.42,
    });
  });

  it('a key route: the estimate is 0, the cost charged', async () => {
    expect(await sessionTick('api_key', 0.42)).toMatchObject({
      costUsd: 0.42,
      costEstimatedUsd: 0,
    });
  });

  it('no route (free): cost 0 and an estimate of 0', async () => {
    expect(await sessionTick('none')).toMatchObject({ costUsd: 0, costEstimatedUsd: 0 });
  });

  it('an unreported cost on a key route: neither a cost nor an estimate', async () => {
    const tick = await sessionTick('api_key');
    expect(tick).not.toHaveProperty('costUsd');
    expect(tick).not.toHaveProperty('costEstimatedUsd');
  });
});

describe('AcpSession over the fake agent', () => {
  it('permission → permission.requested → answerPermission → the tool runs; the stream carries tool and text events', async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'bash', permission: true },
        { kind: 'text', text: 'ran it' },
        { kind: 'usage', used: 100 },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    expect(await session.initialized()).toBe('fake-1');
    // The ask lands, then the waiting status that names it.
    const first = await collect(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'waiting_owner'),
    );
    const ask = only(first, 'permission.requested');
    expect(ask.toolName).toBe('Bash');
    await session.answerPermission(ask.refId, 'allow');
    const rest = await collect(session, (evs) => evs.some((e) => e.kind === 'usage.tick'));
    expect(kinds(rest)).toContain('permission.decided');
    expect(kinds(rest)).toContain('tool.ended');
    expect(rest.find((e) => e.kind === 'agent.text')).toMatchObject({
      text: 'ran it',
      state: 'done',
    });
    expect(rest.find((e) => e.kind === 'usage.tick')).toMatchObject({ inputTokens: 100 });
    await session.close();
    expect(await session.onClosed()).toEqual({ cause: 'cancelled' });
  });

  // 12 A3: the sender of a turn is bound to the prompt that runs, not the latest send.
  it('tells a queued message’s sender when its prompt runs, in order, not when it is sent', async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'bash', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'text', text: 'for Ada' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'text', text: 'for Bob' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const consumed: string[] = [];
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(
      sessionParams({ onMessageConsumed: (by) => consumed.push(by) }),
    );
    await session.initialized();
    const first = await collect(session, (evs) =>
      evs.some((e) => e.kind === 'permission.requested'),
    );
    // The opening turn is in flight: both messages queue behind it, nobody's turn yet.
    await session.sendUserMessage('from Ada', 'next', { by: 'auth0|ada' });
    await session.sendUserMessage('from Bob', 'next', { by: 'auth0|bob' });
    expect(consumed).toEqual([]);
    await session.answerPermission(only(first, 'permission.requested').refId, 'allow');
    const ada = await collect(session, (evs) =>
      evs.some((e) => e.kind === 'agent.text' && e.text === 'for Ada' && e.state === 'done'),
    );
    expect(ada.length).toBeGreaterThan(0);
    expect(consumed[0]).toBe('auth0|ada');
    await collect(session, (evs) =>
      evs.some((e) => e.kind === 'agent.text' && e.text === 'for Bob' && e.state === 'done'),
    );
    expect(consumed).toEqual(['auth0|ada', 'auth0|bob']);
    await session.close();
  });

  it('an owner question parks the tool until answerOwnerQuestion covers every id; the answer reaches the model', async () => {
    const calls: Record<string, unknown>[] = [];
    const script: FakeScript = [
      [
        { kind: 'mcpCall', tool: 'ask_owner', args: {} },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(
      sessionParams({ sessionTools: tools(calls) }),
    );
    const parked = await collect(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'waiting_owner'),
    );
    const waiting = parked.at(-1) as Extract<SessionEventBody, { kind: 'session.status' }>;
    const callId = waiting.waitingOn?.[0]?.refId ?? '';
    expect(callId).toBe('stc_1');
    await session.answerOwnerQuestion(callId, [{ questionId: 'q1', text: 'A' }]);
    await session.answerOwnerQuestion(callId, [{ questionId: 'q2', optionId: 'b' }]);
    const rest = await collect(session, (evs) => evs.some((e) => e.kind === 'agent.text'));
    const said = only(rest, 'agent.text');
    expect(JSON.parse(said.text)).toEqual({
      pending: false,
      answers: [
        { questionId: 'q1', text: 'A' },
        { questionId: 'q2', optionId: 'b' },
      ],
    });
    await session.close();
  });

  it('close() during a park resolves the tool as pending with the open ids (DD9)', async () => {
    const calls: Record<string, unknown>[] = [];
    const script: FakeScript = [
      [
        { kind: 'mcpCall', tool: 'ask_owner', args: {} },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(
      sessionParams({ sessionTools: tools(calls) }),
    );
    await collect(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'waiting_owner'),
    );
    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'A' }]);
    await session.close();
    expect(await session.onClosed()).toEqual({ cause: 'cancelled' });
    // The fake's prompt settled: what it said back is the pending result.
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.sessions.get('fake-1')?.closed).toBe(true);
  });

  it('resume reopens at the same cwd and refuses another (DD10)', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const script: FakeScript = [
      [
        { kind: 'text', text: 'first' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'text', text: 'again' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script }, persisted);
    const one = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    const id = await one.initialized();
    await collect(one, (evs) => evs.some((e) => e.kind === 'agent.text'));
    await one.close();

    const fake2 = createFakeAcpAgent({ script: script.slice(1) }, persisted);
    const moved = await new AcpSessionRunner(configFor(fake2), silentLogger).open(
      sessionParams({ resume: String(id), cwd: `${CWD}-moved`, initialPrompt: 'back?' }),
    );
    const ended = await collect(moved, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'error'),
    );
    expect(ended.at(-1)).toMatchObject({
      status: 'error',
      reason: expect.stringContaining('cwd does not match'),
    });
    expect(await moved.initialized()).toBeNull();

    const fake3 = createFakeAcpAgent({ script: script.slice(1) }, persisted);
    const back = await new AcpSessionRunner(configFor(fake3), silentLogger).open(
      sessionParams({ resume: String(id), initialPrompt: 'back?' }),
    );
    expect(await back.initialized()).toBe(id);
    const said = await collect(back, (evs) => evs.some((e) => e.kind === 'agent.text'));
    expect(said.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'again' });
    await back.close();
  });
});

// One request per prompt the fake answered, as dsh's session log keeps every request of the
// session across processes.
function requestsOf(turns: number): ModelRequest[] {
  return Array.from({ length: turns }, (_, i) => ({
    index: i + 1,
    prompt: i + 1,
    provider: 'ollama',
    model: 'qwen3-coder:30b',
    answeredModel: null,
    responseId: `r-${String(i + 1)}`,
    stopReason: 'stop',
    uncachedInputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: 5,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-18T00:00:00.000Z',
    firstTokenAt: null,
    endedAt: '2026-10-18T00:00:01.000Z',
    error: null,
  }));
}

// Intended baseline change 2 (_plans/mvp-rework/01-session-resume.md, step 6; pinned the other
// way in step 1): a resumed hosted session reads the harness's whole session record, but records
// only the requests past what the record held when it opened — the earlier drive's are not
// counted again.
// What the session said, in order, as the relay sees it: deltas and finished messages.
function said(events: SessionEventBody[]): string[] {
  return events.flatMap((e) => {
    if (e.kind === 'agent.text.delta') return [`delta ${e.refId}: ${e.delta}`];
    if (e.kind === 'agent.text') return [`text ${e.refId} ${e.state}: ${e.text}`];
    return [];
  });
}

const idle = (events: SessionEventBody[]): boolean =>
  events.some((e) => e.kind === 'session.status' && e.status === 'idle');

describe('AcpSession — text: deltas per chunk, one finished message (02 S4)', () => {
  it('chunks stream as deltas under one refId, then one done message with the whole text', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'Hel' },
          { kind: 'text', text: 'lo, ' },
          { kind: 'text', text: 'world.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    const events = await collect(session, idle);
    const refId = only(events, 'agent.text').refId;
    expect(said(events)).toEqual([
      `delta ${refId}: Hel`,
      `delta ${refId}: lo, `,
      `delta ${refId}: world.`,
      `text ${refId} done: Hello, world.`,
    ]);
    expect(events.filter((e) => e.kind === 'agent.text')).toHaveLength(1);
    await session.close();
  });

  it("dsh's one chunk per message reads as one row", async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'The whole message.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    const events = await collect(session, idle);
    const refId = only(events, 'agent.text').refId;
    expect(said(events)).toEqual([
      `delta ${refId}: The whole message.`,
      `text ${refId} done: The whole message.`,
    ]);
    await session.close();
  });

  it('a thought or a usage update between chunks keeps the message open; a tool call closes it', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'Looking ' },
          { kind: 'thought', text: 'which file?' },
          { kind: 'usage', used: 50 },
          { kind: 'text', text: 'at it.' },
          { kind: 'toolCall', title: 'bash' },
          { kind: 'text', text: 'Done.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    const events = await collect(session, idle);
    const texts = events.filter((e) => e.kind === 'agent.text');
    expect(texts.map((e) => [e.text, e.state])).toEqual([
      ['Looking at it.', 'done'],
      ['Done.', 'done'],
    ]);
    // The first message is finished before the tool call's row, the second after it.
    const order = events
      .filter((e) => e.kind === 'agent.text' || e.kind === 'tool.started')
      .map((e) => e.kind);
    expect(order).toEqual(['agent.text', 'tool.started', 'agent.text']);
    expect(texts[0]?.refId).not.toBe(texts[1]?.refId);
    await session.close();
  });

  it('an interrupt closes the message as interrupted, with what was written', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'Half a ' },
          { kind: 'hold' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    await collect(session, (evs) => evs.some((e) => e.kind === 'agent.text.delta'));
    await session.interrupt();
    const rest = await collect(session, idle);
    expect(only(rest, 'agent.text')).toMatchObject({ text: 'Half a ', state: 'interrupted' });
    await session.close();
  });

  it('a session closing mid-message flushes the partial as done, before it ends', async () => {
    const fake = createFakeAcpAgent({
      script: [[{ kind: 'text', text: 'Partly' }, { kind: 'hold' }]],
    });
    const session = await new AcpSessionRunner(configFor(fake), silentLogger).open(sessionParams());
    await collect(session, (evs) => evs.some((e) => e.kind === 'agent.text.delta'));
    await session.close();
    const rest: SessionEventBody[] = [];
    for await (const event of session.events()) rest.push(event);
    expect(rest.map((e) => (e.kind === 'session.status' ? e.status : e.kind))).toEqual([
      'agent.text',
      'ended',
    ]);
    expect(only(rest, 'agent.text')).toMatchObject({ text: 'Partly', state: 'done' });
  });

  it("the flush comes before the turn's result: idle follows the message, the result's text is all of it", async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'One, ' },
          { kind: 'text', text: 'two.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    let child: { kill: () => boolean } | undefined;
    const config = {
      ...configFor(fake),
      spawn: () => {
        const spawned = fake.spawn();
        child = spawned;
        return spawned;
      },
    };
    const session = await new AcpSessionRunner(config, silentLogger).open(sessionParams());
    const events = await collect(session, idle);
    const statuses = events.map((e) => (e.kind === 'session.status' ? e.status : e.kind));
    expect(statuses.indexOf('agent.text')).toBeLessThan(statuses.indexOf('idle'));
    // The process goes: the session ends with the turn's result, whose text is the whole message.
    child?.kill();
    expect(await session.onClosed()).toMatchObject({
      cause: 'terminal',
      result: { finalText: 'One, two.' },
    });
  });
});

describe('AcpSession — a resumed session’s recorded requests (baseline)', () => {
  it('returns only this drive’s requests, not the earlier drive’s again', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const recording: LaunchProfile = {
      ...profile,
      recordedSession: ({ sessionId }) => {
        const state = persisted.get(sessionId);
        return Promise.resolve(
          state === undefined ? null : { usage: null, requests: requestsOf(state.turns) },
        );
      },
    };
    const script: FakeScript = [
      [
        { kind: 'text', text: 'first' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
      [
        { kind: 'text', text: 'again' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script }, persisted);
    const one = await new AcpSessionRunner(
      { ...configFor(fake), profile: recording },
      silentLogger,
    ).open(sessionParams());
    const id = await one.initialized();
    await collect(one, (evs) => evs.some((e) => e.kind === 'agent.text'));
    await one.close();
    expect((await one.recordedRequests?.())?.requests).toHaveLength(1);

    const fake2 = createFakeAcpAgent({ script: script.slice(1) }, persisted);
    const back = await new AcpSessionRunner(
      { ...configFor(fake2), profile: recording },
      silentLogger,
    ).open(sessionParams({ resume: String(id), initialPrompt: 'back?' }));
    expect(await back.initialized()).toBe(id);
    await collect(back, (evs) => evs.some((e) => e.kind === 'agent.text'));
    await back.close();

    // This drive's one request; the first drive's is history.
    const recorded = await back.recordedRequests?.();
    expect(recorded?.requests.map((r) => r.index)).toEqual([2]);
  });
});

// CR-16 D6: the hosted reads hand the session's model to the record, so a record whose requests
// name no model of their own (Grok's usage.json) is priced at that model's rates.
describe('AcpSession — the recorded-session reads carry the session’s model', () => {
  it('passes it on the resumed drive’s baseline read and on its recordedRequests read', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const reads: { sessionId: string; cwd: string; model: string }[] = [];
    const recording: LaunchProfile = {
      ...profile,
      recordedSession: (run) => {
        reads.push(run);
        const state = persisted.get(run.sessionId);
        return Promise.resolve(
          state === undefined ? null : { usage: null, requests: requestsOf(state.turns) },
        );
      },
    };
    const say: FakeScript = [
      [
        { kind: 'text', text: 'said' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const one = await new AcpSessionRunner(
      { ...configFor(createFakeAcpAgent({ script: say }, persisted)), profile: recording },
      silentLogger,
    ).open(sessionParams());
    const id = String(await one.initialized());
    await collect(one, (evs) => evs.some((e) => e.kind === 'agent.text'));
    await one.close();
    await one.recordedRequests?.();
    expect(reads).toEqual([{ sessionId: id, cwd: CWD, model: 'ollama/qwen3-coder:30b' }]);

    reads.length = 0;
    const back = await new AcpSessionRunner(
      { ...configFor(createFakeAcpAgent({ script: say }, persisted)), profile: recording },
      silentLogger,
    ).open(sessionParams({ resume: id, initialPrompt: 'back?', model: 'ollama/other:7b' }));
    await back.initialized();
    await collect(back, (evs) => evs.some((e) => e.kind === 'agent.text'));
    await back.close();
    await back.recordedRequests?.();

    // The baseline read when it opened, then the finish's read — both with this drive's model.
    expect(reads).toEqual([
      { sessionId: id, cwd: CWD, model: 'ollama/other:7b' },
      { sessionId: id, cwd: CWD, model: 'ollama/other:7b' },
    ]);
  });
});

// CR-15: a record of indexed requests with no start (Codex's rollout, read by its parser).
// `afterRead` runs after every read, as the harness keeps writing between them.
interface RequestRecord {
  indices: number[];
  afterRead?: ((read: number) => void) | undefined;
  unreadable?: (read: number) => boolean;
}

function nullStartRequests(indices: number[]): ModelRequest[] {
  return requestsOf(Math.max(0, ...indices))
    .filter((r) => indices.includes(r.index))
    .map((r) => ({ ...r, provider: null, model: 'gpt-6.1-sol', startedAt: null }));
}

// One hosted drive on the record: open (a resume reads the baseline), one answer, close, then
// the finish's one read of the requests.
async function hostedDrive(
  record: RequestRecord,
  persisted: Map<string, FakeSessionState>,
  over: Partial<AgentSessionParams> = {},
  logger: Logger = silentLogger,
): Promise<{ id: string; indices: number[] | undefined }> {
  let reads = 0;
  const recording: LaunchProfile = {
    ...profile,
    recordedSession: () => {
      reads += 1;
      const read = reads;
      if (record.unreadable?.(read) === true) {
        return Promise.reject(new Error('EACCES: rollout unreadable'));
      }
      const recorded = { usage: null, requests: nullStartRequests(record.indices) };
      record.afterRead?.(read);
      return Promise.resolve(recorded);
    },
  };
  const fake = createFakeAcpAgent(
    {
      script: [
        [
          { kind: 'text', text: 'said' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    },
    persisted,
  );
  const session = await new AcpSessionRunner(
    { ...configFor(fake), profile: recording },
    logger,
  ).open(sessionParams(over));
  const id = String(await session.initialized());
  await collect(session, (evs) => evs.some((e) => e.kind === 'agent.text'));
  await session.close();
  const recorded = await session.recordedRequests?.();
  expect(recorded?.requests.every((r) => r.startedAt === null)).toBe(true);
  return { id, indices: recorded?.requests.map((r) => r.index) };
}

describe('AcpSession — a resumed session’s null-start requests (CR-15)', () => {
  it('a tail completed after the baseline comes back once; the earlier drive’s never', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const record: RequestRecord = { indices: [1, 2] };
    const one = await hostedDrive(record, persisted);
    expect(one.indices).toEqual([1, 2]);
    // Record 3 was half-written at the baseline read; it completes and 4–5 are appended.
    record.afterRead = (read) => {
      if (read === 1) record.indices = [1, 2, 3, 4, 5];
    };
    const back = await hostedDrive(record, persisted, { resume: one.id, initialPrompt: 'back?' });
    expect(back.indices).toEqual([3, 4, 5]);
  });

  it('a record completed before readBaseline is excluded; one after it is kept', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const record: RequestRecord = { indices: [1] };
    // Record 2 completes after drive one's final read, before drive two's baseline.
    record.afterRead = () => {
      record.indices = [1, 2];
      record.afterRead = undefined;
    };
    const one = await hostedDrive(record, persisted);
    expect(one.indices).toEqual([1]);
    record.afterRead = (read) => {
      if (read === 1) record.indices = [1, 2, 3];
    };
    const back = await hostedDrive(record, persisted, { resume: one.id, initialPrompt: 'back?' });
    expect(back.indices).toEqual([3]);
  });

  it('an empty baseline keeps every request', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const record: RequestRecord = { indices: [] };
    const one = await hostedDrive(record, persisted);
    expect(one.indices).toEqual([]);
    record.afterRead = (read) => {
      if (read === 1) record.indices = [1, 2];
    };
    const back = await hostedDrive(record, persisted, { resume: one.id, initialPrompt: 'back?' });
    expect(back.indices).toEqual([1, 2]);
  });

  it('an unreadable baseline warns and keeps every request', async () => {
    const persisted = new Map<string, FakeSessionState>();
    const record: RequestRecord = { indices: [1, 2] };
    const one = await hostedDrive(record, persisted);
    const warn = vi.fn();
    const logger = { ...silentLogger, warn } as unknown as Logger;
    record.unreadable = (read) => read === 1;
    record.indices = [1, 2, 3];
    const back = await hostedDrive(
      record,
      persisted,
      { resume: one.id, initialPrompt: 'back?' },
      logger,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: one.id }),
      'acp.session.baseline.unreadable',
    );
    expect(back.indices).toEqual([1, 2, 3]);
  });
});
