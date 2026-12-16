// Exercises the AgentSession port contract through the fake, and the real
// ClaudeSdkInteractiveSession adapter's message-mapping through hand-built
// SDK-shaped fixtures (no live SDK, no credentials — query() is stubbed). These
// tests pin the contract every provider and the orchestrator (Phase 2) rely on:
// ordered event stream, adapter-owned lifecycle status, single-consumer events,
// correlated permission answers, no-ops after close, and error-result handling.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  getSessionRunner,
  registerAgentSessionRunner,
  registerSessionRunner,
  resetAgentSessionRunner,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { ClaudeSdkInteractiveSession } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import {
  type FakeAgentSession,
  FakeAgentSessionRunner,
} from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { sessionEvent } from '../../_helpers/session-events.js';

// The fan-out caps the runner reads per session (settings-registry 6.2) and hands `start`.
const CAPS = { spawnDepth: 1, concurrent: 3 };

const params: AgentSessionParams = {
  cwd: '/data/worktrees/cr-1',
  initialPrompt: 'Start the review.',
  model: 'claude-sonnet-4',
  permissionMode: 'default',
  authMode: 'subscription',
};

async function collect(iterable: AsyncIterable<SessionEventBody>): Promise<SessionEventBody[]> {
  const out: SessionEventBody[] = [];
  for await (const event of iterable) {
    out.push(event);
  }
  return out;
}

describe('AgentSession port (via fake)', () => {
  // execution-profiles Phase 4 — the port is a per-harness registry now, plus
  // one override that shadows every harness (what AGENT_SESSION_REPLAY uses).
  it('register/get/reset wires and unwires a harness runner', () => {
    const runner = new FakeAgentSessionRunner();
    registerSessionRunner('claude_code', runner);
    expect(getSessionRunner('claude_code')).toBe(runner);

    resetAgentSessionRunner();
    expect(() => getSessionRunner('claude_code')).toThrow(/No session runner registered/);
  });

  it('names the harness when none is registered for it', () => {
    registerSessionRunner('claude_code', new FakeAgentSessionRunner());
    expect(() => getSessionRunner('dsh')).toThrow(/dsh/);
    resetAgentSessionRunner();
  });

  it('lets the override shadow every harness — the replay contract', () => {
    const perHarness = new FakeAgentSessionRunner();
    const override = new FakeAgentSessionRunner();
    registerSessionRunner('claude_code', perHarness);
    registerAgentSessionRunner(override);
    // Both the registered harness AND one with no registration at all.
    expect(getSessionRunner('claude_code')).toBe(override);
    expect(getSessionRunner('dsh')).toBe(override);
    resetAgentSessionRunner();
  });

  it('injects adapter-owned thinking first and idle before the terminal status', async () => {
    // Scripts must NOT include lifecycle statuses — the fake owns them,
    // mirroring the real adapter (drain() pushes thinking; applyResult pushes
    // idle, the usage tick, then the terminal). Tool events are scripted so
    // their kind order and field round-trip are pinned.
    const script: SessionEventBody[] = [
      sessionEvent.started('sess-1'),
      sessionEvent.delta('Hel'),
      sessionEvent.delta('lo'),
      sessionEvent.text('Hello'),
      sessionEvent.toolStarted('tu-1', 'Bash', 'Bash ls'),
      sessionEvent.toolEnded('tu-1', 'file.txt'),
      sessionEvent.ended(),
    ];
    const runner = new FakeAgentSessionRunner(script);
    const session = await runner.open(params);
    const events = await collect(session.events());

    expect(events.map((e) => e.kind)).toEqual([
      'session.status', // started (scripted — it carries the provider id)
      'session.status', // thinking, injected after started
      'agent.text.delta',
      'agent.text.delta',
      'agent.text',
      'tool.started',
      'tool.ended',
      'session.status', // idle, injected before the terminal
      'session.status', // ended
    ]);
    expect(events[1]).toEqual(sessionEvent.status('thinking'));
    expect(events[7]).toEqual(sessionEvent.status('idle'));
    expect(events[5]).toEqual(sessionEvent.toolStarted('tu-1', 'Bash', 'Bash ls'));
    expect(events[6]).toEqual(sessionEvent.toolEnded('tu-1', 'file.txt'));
  });

  it('ends the stream right after a terminal error status', async () => {
    const script: SessionEventBody[] = [
      sessionEvent.started('sess-e'),
      sessionEvent.errored('boom'),
      // Anything after a terminal error must NOT be emitted.
      sessionEvent.text('unreachable'),
    ];
    const runner = new FakeAgentSessionRunner(script);
    const session = await runner.open(params);
    const events = await collect(session.events());

    expect(events.map((e) => e.kind)).toEqual([
      'session.status',
      'session.status',
      'session.status',
      'session.status',
    ]);
    expect(events.at(-1)).toEqual(sessionEvent.errored('boom'));
    expect(events.some((e) => e.kind === 'agent.text')).toBe(false);
  });

  it('events() is single-consumer: a second call throws', async () => {
    const runner = new FakeAgentSessionRunner([sessionEvent.ended()]);
    const session = await runner.open(params);
    session.events();
    expect(() => session.events()).toThrow(/single-consumer/);
  });

  it('records params on open and follow-up user messages', async () => {
    const runner = new FakeAgentSessionRunner([]);
    const session = await runner.open(params);

    await session.sendUserMessage('focus on tests');
    await session.sendUserMessage('then ship it');

    expect(runner.opened).toHaveLength(1);
    expect(runner.opened[0]?.initialPrompt).toBe('Start the review.');
    expect((session as FakeAgentSession).sentUserMessages).toEqual([
      'focus on tests',
      'then ship it',
    ]);
  });

  it('records a permission ALLOW answer once its request was streamed', async () => {
    const runner = new FakeAgentSessionRunner([
      sessionEvent.permissionRequested('tu-1', 'Bash', { cmd: 'ls' }),
      sessionEvent.ended(),
    ]);
    const session = await runner.open(params);
    // Consume the stream so the request is observed and correlated.
    await collect(session.events());

    await session.answerPermission('tu-1', 'allow');

    expect(runner.lastSession?.permissionAnswers).toEqual([
      { toolUseId: 'tu-1', decision: 'allow' },
    ]);
  });

  it('records a permission DENY answer with a message', async () => {
    const runner = new FakeAgentSessionRunner([
      sessionEvent.permissionRequested('tu-2', 'Bash', { cmd: 'rm -rf /' }),
      sessionEvent.ended(),
    ]);
    const session = await runner.open(params);
    await collect(session.events());

    await session.answerPermission('tu-2', 'deny', 'too dangerous');

    expect(runner.lastSession?.permissionAnswers).toEqual([
      { toolUseId: 'tu-2', decision: 'deny', message: 'too dangerous' },
    ]);
  });

  it('ignores an answer for an unmatched / already-answered permission id', async () => {
    const runner = new FakeAgentSessionRunner([
      sessionEvent.permissionRequested('tu-1', 'Bash'),
      sessionEvent.ended(),
    ]);
    const session = await runner.open(params);
    await collect(session.events());

    // Wrong id, and a double-answer of the matched id, are both no-ops.
    await session.answerPermission('does-not-exist', 'allow');
    await session.answerPermission('tu-1', 'allow');
    await session.answerPermission('tu-1', 'deny');

    expect(runner.lastSession?.permissionAnswers).toEqual([
      { toolUseId: 'tu-1', decision: 'allow' },
    ]);
  });

  it('records interrupt and close', async () => {
    const runner = new FakeAgentSessionRunner([]);
    const session = await runner.open(params);

    await session.interrupt();
    await session.close();

    expect(runner.lastSession?.interruptCount).toBe(1);
    expect(runner.lastSession?.closed).toBe(true);
  });

  it('is a no-op for interact calls after close, and close is idempotent', async () => {
    const runner = new FakeAgentSessionRunner([
      sessionEvent.permissionRequested('tu-1', 'Bash'),
      sessionEvent.ended(),
    ]);
    const session = await runner.open(params);
    await collect(session.events());

    await session.close();
    await session.close(); // idempotent

    await session.sendUserMessage('after close');
    await session.answerPermission('tu-1', 'allow');
    await session.interrupt();

    const last = runner.lastSession;
    expect(last?.sentUserMessages).toEqual([]);
    expect(last?.permissionAnswers).toEqual([]);
    expect(last?.interruptCount).toBe(0);
    expect(last?.closed).toBe(true);
  });

  it('parks the event stream until close when scripted events run out', async () => {
    const runner = new FakeAgentSessionRunner([sessionEvent.started('sess-2')]);
    const session = await runner.open(params);

    const iterator = session.events()[Symbol.asyncIterator]();
    // The scripted 'started' carries the provider id; 'thinking' follows it.
    expect(await iterator.next()).toEqual({
      value: sessionEvent.started('sess-2'),
      done: false,
    });
    expect(await iterator.next()).toEqual({
      value: sessionEvent.status('thinking'),
      done: false,
    });

    // The next pull parks; resolving it requires close().
    const pending = iterator.next();
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await session.close();
    const ended = await pending;
    expect(ended.done).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Real adapter message-mapping, driven by literal SDK-shaped fixtures so the
// hand-mirrored SdkMessage assumptions (which `pnpm typecheck` cannot verify —
// the SDK import is widened to `any`) are pinned.
// ---------------------------------------------------------------------------

const noop = (): undefined => undefined;
const noopLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

// Stubs SdkModule.query() with an async iterable over the given messages.
function stubSdk(messages: Record<string, unknown>[]): unknown {
  function makeIterable(): AsyncIterable<Record<string, unknown>> {
    let i = 0;
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<Record<string, unknown>>> => {
          const value = messages[i++];
          return Promise.resolve(
            value === undefined ? { value: undefined, done: true } : { value, done: false },
          );
        },
      }),
    };
  }
  return {
    query: () => {
      const handle = makeIterable() as AsyncIterable<Record<string, unknown>> & {
        interrupt: () => Promise<void>;
        streamInput: () => Promise<void>;
      };
      handle.interrupt = () => Promise.resolve();
      handle.streamInput = () => Promise.resolve();
      return handle;
    },
  };
}

// Drives the real adapter against hand-built SDK fixtures (no live SDK).
function runAdapter(messages: Record<string, unknown>[]): Promise<SessionEventBody[]> {
  const session = new ClaudeSdkInteractiveSession('ias_test', params, noopLogger);
  session.start(stubSdk(messages) as Parameters<typeof session.start>[0], CAPS);
  return collect(session.events());
}

// A promise that never settles — the stub SDK "waiting on the model".
function forever<T>(): Promise<T> {
  return new Promise<T>(() => {
    // Deliberately never resolves.
  });
}

// The owner's turn has to land on the SAME iterable `query({ prompt })` is
// reading. `streamInput(asyncOnce(msg))` looked equivalent and was not: the
// one-shot iterable completes, the SDK reads that as end-of-input, and the
// session dies one turn after every message the owner sends.
describe('ClaudeSdkInteractiveSession — the session survives its own replies', () => {
  let prevKey: string | undefined;

  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('enqueues an owner message on the open prompt stream, never via streamInput', async () => {
    let prompt: AsyncIterable<{ message: { content: string } }> | undefined;
    let streamInputCalls = 0;

    const sdk = {
      query: (opts: { prompt: AsyncIterable<{ message: { content: string } }> }) => {
        prompt = opts.prompt;
        const handle = {
          [Symbol.asyncIterator]: () => ({
            // Never yields and never completes: a live session waiting on the
            // model. If the adapter ends the input stream, THAT is what would
            // end the session — not this.
            next: () => forever<IteratorResult<Record<string, unknown>>>(),
          }),
          interrupt: () => Promise.resolve(),
          streamInput: () => {
            streamInputCalls += 1;
            return Promise.resolve();
          },
        };
        return handle;
      },
    };

    const session = new ClaudeSdkInteractiveSession('ias_test', params, noopLogger);
    session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
    await session.sendUserMessage('change the copyright holder to Johann');

    if (prompt === undefined) throw new Error('query() never received a prompt stream');
    const turns = prompt[Symbol.asyncIterator]();
    // Turn 1 is the seeded initial prompt, turn 2 is the owner's message —
    // both on the one stream that stays open for the session's life.
    expect((await turns.next()).value?.message.content).toBe(params.initialPrompt);
    expect((await turns.next()).value?.message.content).toBe(
      'change the copyright holder to Johann',
    );
    expect(streamInputCalls).toBe(0);

    // And the stream is still open — the next read is pending, not `done`.
    const settled = await Promise.race([
      turns.next().then(() => 'settled' as const),
      Promise.resolve('pending' as const),
    ]);
    expect(settled).toBe('pending');
  });
});

// 12 A3: the sender of a turn is bound to the message the SDK pulls, not to the latest send — a
// steer (`now`) included. Two people's messages queued: each is told as the SDK reads it.
describe('ClaudeSdkInteractiveSession — the turn’s sender (12 A3)', () => {
  let prevKey: string | undefined;

  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('tells each message’s sender when the SDK pulls it from inbound, not when it is sent', async () => {
    let prompt: AsyncIterable<{ message: { content: string } }> | undefined;
    const sdk = {
      query: (opts: { prompt: AsyncIterable<{ message: { content: string } }> }) => {
        prompt = opts.prompt;
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => forever<IteratorResult<Record<string, unknown>>>(),
          }),
          interrupt: () => Promise.resolve(),
          streamInput: () => Promise.resolve(),
        };
      },
    };
    const consumed: string[] = [];
    const session = new ClaudeSdkInteractiveSession(
      'ias_test',
      { ...params, onMessageConsumed: (by) => consumed.push(by) },
      noopLogger,
    );
    session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
    await session.sendUserMessage('first, from Ada', 'next', { by: 'auth0|ada' });
    await session.sendUserMessage('a steer from Bob', 'now', { by: 'auth0|bob' });
    await session.sendUserMessage('a nudge with no sender');
    // Sent, not consumed: nobody is the turn's sender yet.
    expect(consumed).toEqual([]);

    if (prompt === undefined) throw new Error('query() never received a prompt stream');
    const turns = prompt[Symbol.asyncIterator]();
    expect((await turns.next()).value?.message.content).toBe(params.initialPrompt);
    expect(consumed).toEqual([]);
    expect((await turns.next()).value?.message.content).toBe('first, from Ada');
    expect(consumed).toEqual(['auth0|ada']);
    expect((await turns.next()).value?.message.content).toBe('a steer from Bob');
    expect(consumed).toEqual(['auth0|ada', 'auth0|bob']);
    // A message with no sender leaves the sender as it was.
    expect((await turns.next()).value?.message.content).toBe('a nudge with no sender');
    expect(consumed).toEqual(['auth0|ada', 'auth0|bob']);
  });
});

describe('ClaudeSdkInteractiveSession adapter message-mapping', () => {
  let prevKey: string | undefined;

  beforeEach(() => {
    // buildSubprocessEnv() requires the subscription's token; the value is
    // never used by the stubbed query().
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('maps init / stream_event / assistant text+tool_use / tool_result / success result', async () => {
    const events = await runAdapter([
      { type: 'system', subtype: 'init', session_id: 'prov-1' },
      { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Hi' } } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Running a command' },
            { type: 'tool_use', id: 'tu-9', name: 'Bash', input: { command: 'ls' } },
          ],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu-9', content: 'file.txt' }] },
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'All done',
        session_id: 'prov-1',
        stop_reason: 'end_turn',
        total_cost_usd: 0.01,
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    ]);

    expect(events.map((e) => e.kind)).toEqual([
      'session.status', // thinking — the turn stream opened
      'session.status', // started — carries the provider session id
      'agent.text.delta',
      'agent.text',
      'tool.started',
      'tool.ended',
      'session.status', // idle
      'usage.tick',
      'session.status', // ended
    ]);
    expect(events[1]).toEqual({
      kind: 'session.status',
      actor: 'system',
      status: 'started',
      providerSessionId: 'prov-1',
    });
    // The tool step is categorised and labelled at the boundary, so no client
    // has to know what 'Bash' means.
    expect(events[4]).toMatchObject({
      kind: 'tool.started',
      refId: 'tu-9',
      toolName: 'Bash',
      category: 'exec',
      label: 'Bash ls',
    });
    expect(events[5]).toMatchObject({
      kind: 'tool.ended',
      refId: 'tu-9',
      outcome: 'ok',
      summary: 'file.txt',
    });
    // The deltas and the folded message share a refId, so a viewer that saw
    // the stream and one that replays the log converge on ONE message.
    const delta = events[2];
    const text = events[3];
    if (delta?.kind !== 'agent.text.delta' || text?.kind !== 'agent.text') {
      throw new Error('expected a delta then its folded text');
    }
    expect(text.refId).toBe(delta.refId);
    expect(text.text).toBe('Running a command');

    expect(events[7]).toEqual({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'session',
      inputTokens: 10,
      outputTokens: 5,
      // CR-17: the turn's cached share rides the tick (this fixture's result reports none).
      cachedInputTokens: 0,
      costUsd: 0.01,
      // tokens-and-cost-everywhere 5.2: its estimated share by the session's route — Claude Code
      // interactive runs on the plan, so the whole amount is an estimate.
      costEstimatedUsd: 0.01,
    });
  });

  it('maps tool_progress and tool_use_summary (previously dropped on the floor)', async () => {
    const events = await runAdapter([
      { type: 'system', subtype: 'init', session_id: 'prov-p' },
      { type: 'tool_progress', tool_use_id: 'tu-1', tool_name: 'Bash', elapsed_time_seconds: 2.5 },
      {
        type: 'tool_use_summary',
        summary: 'read 14 files',
        preceding_tool_use_ids: ['tu-1', 'tu-2'],
      },
    ]);

    expect(events[2]).toEqual({
      kind: 'tool.progress',
      actor: 'agent',
      refId: 'tu-1',
      elapsedMs: 2500,
      transient: true,
    });
    expect(events[3]).toEqual({
      kind: 'tool.run.summary',
      actor: 'agent',
      summary: 'read 14 files',
      toolRefIds: ['tu-1', 'tu-2'],
    });
  });

  // A `result` is a TURN boundary, not the end of the session: in a
  // streaming-input session the SDK sends one after every turn and then waits
  // for the next message. Emitting the terminal status here is what once made
  // a session go deaf after Claude's first reply — the bridge stops relaying
  // on terminal, so nothing routed the owner's next message anywhere.
  it('reports an error result as a note and stays open — the turn failed, not the session', async () => {
    const events = await runAdapter([
      { type: 'system', subtype: 'init', session_id: 'prov-2' },
      {
        type: 'result',
        subtype: 'error_max_turns',
        is_error: true,
        errors: ['hit the turn cap', 'and another'],
        session_id: 'prov-2',
      },
    ]);

    expect(events.map((e) => e.kind)).toEqual([
      'session.status', // thinking
      'session.status', // started
      'system.note', // the turn's error
      'session.status', // idle — still open, still accepting input
      'usage.tick',
      'session.status', // ended, because the STREAM ended
    ]);
    const note = events[2];
    if (note?.kind !== 'system.note') throw new Error('expected a note');
    expect(note.level).toBe('error');
    expect(note.text).toBe('hit the turn cap\nand another');

    const idle = events[3];
    if (idle?.kind !== 'session.status') throw new Error('expected a status');
    expect(idle.status).toBe('idle');

    // The one terminal, and it comes from the stream ending — not the result.
    const terminal = events.at(-1);
    if (terminal?.kind !== 'session.status') throw new Error('expected a terminal status');
    expect(terminal.status).toBe('ended');
  });

  it('falls back to the error subtype when no error messages are present', async () => {
    const events = await runAdapter([
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: [],
        session_id: 'prov-3',
      },
    ]);
    const note = events.find((e) => e.kind === 'system.note');
    if (note?.kind !== 'system.note') throw new Error('expected a note');
    expect(note.level).toBe('error');
    expect(note.text).toBe('error_during_execution');
  });

  it('emits exactly one terminal status, however the session ends', async () => {
    const events = await runAdapter([
      { type: 'system', subtype: 'init', session_id: 'prov-4' },
      { type: 'result', subtype: 'success', is_error: false, session_id: 'prov-4' },
      { type: 'result', subtype: 'success', is_error: false, session_id: 'prov-4' },
    ]);

    const terminals = events.filter(
      (e) => e.kind === 'session.status' && (e.status === 'ended' || e.status === 'error'),
    );
    expect(terminals).toHaveLength(1);
    // Two turns completed, so two idle marks and two usage ticks — and the
    // session stayed open across both.
    expect(events.filter((e) => e.kind === 'usage.tick')).toHaveLength(2);
  });
});

// code-harness-architecture DD9 — the park contract on the REAL adapter: a
// close while an owner ask is parked resolves the hosted tool with `pending`
// and the ids still open, the same shape the fake and every other host return.
describe('ClaudeSdkInteractiveSession — the park contract', () => {
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('close() during a parked ask resolves the tool with pending and the ids still unanswered', async () => {
    type Wrapped = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
    let wrapped: Wrapped | undefined;
    const sdk = {
      createSdkMcpServer: (spec: unknown): unknown => spec,
      tool: (_name: string, _description: string, _schema: unknown, handler: Wrapped): unknown => {
        wrapped = handler;
        return { handler };
      },
      query: () => {
        const handle = {
          [Symbol.asyncIterator]: () => ({
            next: (): Promise<IteratorResult<Record<string, unknown>>> => forever(),
          }),
        } as AsyncIterable<Record<string, unknown>> & {
          interrupt: () => Promise<void>;
          streamInput: () => Promise<void>;
        };
        handle.interrupt = () => Promise.resolve();
        handle.streamInput = () => Promise.resolve();
        return handle;
      },
    };
    const session = new ClaudeSdkInteractiveSession(
      'ias_park',
      {
        ...params,
        sessionTools: {
          serverName: 'rogo',
          tools: [
            {
              name: 'ask_owner',
              description: 'ask',
              inputSchema: {},
              handler: (_input, ctx) => ctx.awaitOwnerAnswer(ctx.callId, ['q1', 'q2']),
            },
          ],
        },
      },
      noopLogger,
    );
    session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
    if (!wrapped) throw new Error('the tool was not hosted');

    const result = wrapped({});
    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'A' }]);
    await session.close();
    const outcome = await result;
    expect(JSON.parse(outcome.content[0]?.text ?? '{}')).toEqual({
      pending: true,
      questionIds: ['q2'],
    });
  });
});

// What the adapter hands the SDK's query() for these params.
function optionsOf(
  sessionParams: AgentSessionParams,
  drive: { sessionId?: string; baselineCostUsd: number },
): Record<string, unknown> {
  let seen: Record<string, unknown> | undefined;
  const sdk = {
    query: (opts: { options: Record<string, unknown> }) => {
      seen = opts.options;
      return (stubSdk([]) as { query: () => unknown }).query();
    },
  };
  const session = new ClaudeSdkInteractiveSession('ias_fork', sessionParams, noopLogger, drive);
  session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
  if (seen === undefined) throw new Error('query() was never called');
  return seen;
}

// 04-join-any-session, step 9 ("Ask a copy"): a fork opens the SDK on the source transcript
// (`resume`) with `forkSession` and the new id the runner chose; a plain resume carries neither.
describe('ClaudeSdkInteractiveSession — a fork', () => {
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('resumes the source with forkSession and the fork’s own id', () => {
    const options = optionsOf(
      { ...params, resume: 'run-session-1', forkSession: true },
      { sessionId: 'copy-session-1', baselineCostUsd: 0 },
    );
    expect(options).toMatchObject({
      resume: 'run-session-1',
      forkSession: true,
      sessionId: 'copy-session-1',
    });
  });

  it('a plain resume carries no forkSession and no new id', () => {
    const options = optionsOf({ ...params, resume: 'run-session-1' }, { baselineCostUsd: 0 });
    expect(options['resume']).toBe('run-session-1');
    expect(options).not.toHaveProperty('forkSession');
    expect(options).not.toHaveProperty('sessionId');
  });
});

// _plans/chats-read-code.md, 1.7: a session asked to confine its reads hands the SDK the inline
// setting that refuses Read/Grep/Glob outside `cwd` plus `additionalDirectories`; any other session's
// options carry no `settings` at all. And a call the CLI turns into an ask because it reaches
// outside those folders (`blockedPath` — a Bash command, which the setting does not fence) is
// denied, whatever `allowedTools` says.
describe('ClaudeSdkInteractiveSession — read confinement', () => {
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  type CanUseTool = (
    toolName: string,
    input: Record<string, unknown>,
    opts: { signal: AbortSignal; toolUseID: string; blockedPath?: string; decisionReason?: string },
  ) => Promise<{ behavior: 'allow' | 'deny'; message?: string; updatedInput?: unknown }>;

  // A live session (the SDK stream never ends) and the options it handed query().
  function liveSession(sessionParams: AgentSessionParams): {
    session: ClaudeSdkInteractiveSession;
    options: Record<string, unknown>;
    canUseTool: CanUseTool;
  } {
    let seen: Record<string, unknown> | undefined;
    const sdk = {
      query: (opts: { options: Record<string, unknown> }) => {
        seen = opts.options;
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => forever<IteratorResult<Record<string, unknown>>>(),
          }),
          interrupt: () => Promise.resolve(),
          streamInput: () => Promise.resolve(),
        };
      },
    };
    const session = new ClaudeSdkInteractiveSession('ias_confine', sessionParams, noopLogger);
    session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
    if (seen === undefined) throw new Error('query() was never called');
    return { session, options: seen, canUseTool: seen['canUseTool'] as CanUseTool };
  }

  it('forwards blockReadsOutsideWorkingDirectories only when confineReads is true', async () => {
    const confined = liveSession({
      ...params,
      additionalDirectories: ['/data/checkouts/conv-1'],
      confineReads: true,
    });
    expect(confined.options['settings']).toEqual({
      permissions: { blockReadsOutsideWorkingDirectories: true },
    });
    expect(confined.options['additionalDirectories']).toEqual(['/data/checkouts/conv-1']);

    const plain = liveSession({ ...params, additionalDirectories: ['/data/checkouts/conv-1'] });
    expect(plain.options).not.toHaveProperty('settings');

    const off = liveSession({ ...params, confineReads: false });
    expect(off.options).not.toHaveProperty('settings');

    await Promise.all([confined.session.close(), plain.session.close(), off.session.close()]);
  });

  it('denies a request carrying blockedPath even for an allowed tool, recorded as automatic', async () => {
    const { session, canUseTool } = liveSession({
      ...params,
      allowedTools: ['Bash', 'Read'],
      confineReads: true,
    });
    const events = collect(session.events());
    const decision = await canUseTool(
      'Bash',
      { command: 'cat /data/checkouts/conv-2/secret.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tu-out',
        blockedPath: '/data/checkouts/conv-2/secret.ts',
        decisionReason: 'Path is outside allowed working directories',
      },
    );
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toContain('/data/checkouts/conv-2/secret.ts');

    await session.close();
    const decided = (await events).filter((e) => e.kind === 'permission.decided');
    expect(decided).toEqual([
      expect.objectContaining({ refId: 'tu-out', decision: 'deny', isAutomatic: true }),
    ]);
  });

  it('full Ask permits built-ins and outside paths without a permission card', async () => {
    const { session, options, canUseTool } = liveSession({
      ...params,
      askAccess: 'full',
      permissionMode: 'bypassPermissions',
      confineReads: false,
      additionalDirectories: ['/src', '/data'],
    });
    expect(options['permissionMode']).toBe('bypassPermissions');
    expect(options).not.toHaveProperty('settings');
    expect(options).not.toHaveProperty('tools');
    const events = collect(session.events());
    for (const name of ['Bash', 'Edit', 'Write', 'Read', 'Grep', 'Glob']) {
      const input = { path: '/src/repo/file.ts' };
      expect(
        await canUseTool(name, input, {
          signal: new AbortController().signal,
          toolUseID: `full-${name}`,
          blockedPath: '/src/repo/file.ts',
        }),
      ).toEqual({ behavior: 'allow', updatedInput: input });
    }
    await session.close();
    const recorded = await events;
    expect(recorded.filter((event) => event.kind === 'permission.requested')).toEqual([]);
    expect(recorded.filter((event) => event.kind === 'permission.decided')).toHaveLength(6);
  });

  it('still allows an allowed tool when the request carries no blockedPath', async () => {
    const { session, canUseTool } = liveSession({
      ...params,
      allowedTools: ['Read'],
      confineReads: true,
    });
    const input = { file_path: '/data/worktrees/cr-1/README.md' };
    const decision = await canUseTool('Read', input, {
      signal: new AbortController().signal,
      toolUseID: 'tu-in',
    });
    expect(decision).toEqual({ behavior: 'allow', updatedInput: input });
    await session.close();
  });
});
