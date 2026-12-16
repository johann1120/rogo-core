// Session-tool hosting contract (request-intake §3.2/§5), pinned against
// the fake so consumers written on the fake behave like the SDK adapter:
//   - invokeTool runs the handler with a live SessionToolContext
//   - awaitOwnerAnswer accumulates partial answer deliveries until every
//     expected question id is covered
//   - close() resolves a parked wait as `pending`, naming the ids still unanswered (DD9)
//   - 11-rogo-toolsets R4: a hosted Claude session mounts its own tools and each Rogo toolset as
//     one in-process server each (one call-id sequence across them), the open without toolsets is
//     unchanged, and a headless run's params have no toolsets at all (by type)

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type {
  AgentSessionParams,
  OwnerAnswer,
  SessionEventBody,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeSdkInteractiveSession } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import { buildSdkMcpServers } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { sessionEvent } from '../../_helpers/session-events.js';

function baseParams(overrides: Partial<AgentSessionParams>): AgentSessionParams {
  return {
    cwd: '/data/rogo/worktrees/w',
    initialPrompt: 'go',
    model: 'claude-sonnet-4-5',
    permissionMode: 'default',
    authMode: 'subscription',
    ticketId: 'ticket-1',
    correlationId: 'corr-1',
    ...overrides,
  };
}

describe('FakeAgentSession — session tools', () => {
  it('invokeTool runs the handler with ctx and emits events into the stream', async () => {
    const runner = new FakeAgentSessionRunner();
    const seen: { input: Record<string, unknown>; ticketId?: string }[] = [];
    await runner.open(
      baseParams({
        sessionTools: {
          serverName: 'rogo_assessment',
          tools: [
            {
              name: 'record_decision',
              description: 'record',
              inputSchema: {},
              handler: (input, ctx): Promise<unknown> => {
                seen.push({
                  input,
                  ...(ctx.ticketId !== undefined && { ticketId: ctx.ticketId }),
                });
                ctx.emitEvent(sessionEvent.text('noted'));
                return Promise.resolve({ recorded: true });
              },
            },
          ],
        },
      }),
    );
    const session = runner.lastSession;
    if (!session) throw new Error('no session');

    const events: SessionEventBody[] = [];
    const iterator = session.events()[Symbol.asyncIterator]();
    // The fake owns the lifecycle: 'thinking' comes first.
    const first = await iterator.next();
    if (!first.done) events.push(first.value);

    const outcome = await session.invokeTool('record_decision', { id: 'd1' });
    const second = await iterator.next();
    if (!second.done) events.push(second.value);

    expect(outcome).toEqual({ outcome: 'result', value: { recorded: true } });
    expect(seen).toEqual([{ input: { id: 'd1' }, ticketId: 'ticket-1' }]);
    expect(events).toEqual([sessionEvent.status('thinking'), sessionEvent.text('noted')]);
  });

  it('awaitOwnerAnswer resolves only once every question id is covered (partial deliveries accumulate)', async () => {
    const runner = new FakeAgentSessionRunner();
    let resolved: OwnerAnswer | undefined;
    await runner.open(
      baseParams({
        sessionTools: {
          serverName: 'rogo_assessment',
          tools: [
            {
              name: 'ask_owner',
              description: 'ask',
              inputSchema: {},
              handler: async (_input, ctx): Promise<unknown> => {
                resolved = await ctx.awaitOwnerAnswer(ctx.callId, ['q1', 'q2']);
                return { answered: resolved.pending ? 0 : resolved.answers.length };
              },
            },
          ],
        },
      }),
    );
    const session = runner.lastSession;
    if (!session) throw new Error('no session');

    const pending = session.invokeTool('ask_owner', {});
    await Promise.resolve();
    expect(resolved).toBeUndefined();

    // First partial delivery — not covered yet, still blocked.
    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'A' }]);
    await Promise.resolve();
    expect(resolved).toBeUndefined();

    // Unknown question ids are ignored; covering q2 completes the batch.
    await session.answerOwnerQuestion('stc_1', [
      { questionId: 'q9', text: 'noise' },
      { questionId: 'q2', optionId: 'opt-b' },
    ]);
    const outcome = await pending;

    expect(resolved).toEqual({
      pending: false,
      answers: [
        { questionId: 'q1', text: 'A' },
        { questionId: 'q2', optionId: 'opt-b' },
      ],
    });
    expect(outcome).toEqual({ outcome: 'result', value: { answered: 2 } });
  });

  it('close() resolves a parked owner-answer wait as pending, naming the ids still unanswered', async () => {
    const runner = new FakeAgentSessionRunner();
    let resolved: OwnerAnswer | undefined;
    await runner.open(
      baseParams({
        sessionTools: {
          serverName: 'rogo_assessment',
          tools: [
            {
              name: 'ask_owner',
              description: 'ask',
              inputSchema: {},
              handler: async (_input, ctx): Promise<unknown> => {
                resolved = await ctx.awaitOwnerAnswer(ctx.callId, ['q1', 'q2']);
                return { answered: resolved.pending ? 0 : resolved.answers.length };
              },
            },
          ],
        },
      }),
    );
    const session = runner.lastSession;
    if (!session) throw new Error('no session');

    const pending = session.invokeTool('ask_owner', {});
    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'only one' }]);
    await session.close();
    await pending;

    // The aborted ask never wedges its handler — and it comes back NAMED as
    // pending with the ids still open, never as a partial set dressed as a
    // complete one (code-harness-architecture DD9).
    expect(resolved).toEqual({ pending: true, questionIds: ['q2'] });
  });
});

// ── 11-rogo-toolsets R4: several servers on a hosted Claude session ─────────

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

const noop = (): undefined => undefined;
const logger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

// A model that never answers.
function never(): Promise<IteratorResult<Record<string, unknown>>> {
  return new Promise(noop);
}

// The SDK's two tool-host functions, recording what they were handed.
function recordingSdk() {
  const servers: { name: string; tools: { name: string; handler: Handler }[] }[] = [];
  return {
    servers,
    sdk: {
      createSdkMcpServer: (spec: { name: string; tools: unknown[] }): unknown => {
        servers.push(spec as (typeof servers)[number]);
        return { server: spec.name };
      },
      tool: (name: string, _description: string, _schema: unknown, handler: Handler): unknown => ({
        name,
        handler,
      }),
    } as unknown as Parameters<typeof buildSdkMcpServers>[0],
  };
}

function server(serverName: string, names: string[]): SessionToolServer {
  return {
    serverName,
    tools: names.map((name) => ({
      name,
      description: name,
      inputSchema: { id: z.string().optional() },
      handler: (_input: Record<string, unknown>, ctx: { callId: string }) =>
        Promise.resolve({ server: serverName, callId: ctx.callId }),
    })),
  };
}

const bindingsNoop = {
  emitEvent: (): void => undefined,
  awaitOwnerAnswer: (): Promise<OwnerAnswer> => Promise.resolve({ pending: false, answers: [] }),
};

describe('buildSdkMcpServers — several servers', () => {
  it('one in-process server per tool server, in order, one call-id sequence across them', async () => {
    const { sdk, servers } = recordingSdk();
    const mounted = buildSdkMcpServers(
      sdk,
      [
        server('rogo_target_chat', ['submit']),
        server('rogo-cr', ['explain_cr']),
        server('rogo-work', ['explain_work_item']),
      ],
      bindingsNoop,
    );
    expect(Object.keys(mounted)).toEqual(['rogo_target_chat', 'rogo-cr', 'rogo-work']);
    expect(servers.map((s) => [s.name, s.tools.map((t) => t.name)])).toEqual([
      ['rogo_target_chat', ['submit']],
      ['rogo-cr', ['explain_cr']],
      ['rogo-work', ['explain_work_item']],
    ]);
    const cr = await servers[1]?.tools[0]?.handler({});
    const work = await servers[2]?.tools[0]?.handler({});
    expect(JSON.parse(cr?.content[0]?.text ?? '{}')).toEqual({
      server: 'rogo-cr',
      callId: 'stc_1',
    });
    expect(JSON.parse(work?.content[0]?.text ?? '{}')).toEqual({
      server: 'rogo-work',
      callId: 'stc_2',
    });
  });

  it('refuses two servers under one name', () => {
    const { sdk } = recordingSdk();
    expect(() =>
      buildSdkMcpServers(sdk, [server('rogo-cr', ['a']), server('rogo-cr', ['b'])], bindingsNoop),
    ).toThrow(/share a name/);
  });
});

// The `mcpServers` the session hands `query()`, read from a stub that never answers.
function mcpServersOpenedWith(params: AgentSessionParams): Record<string, unknown> | undefined {
  const { sdk } = recordingSdk();
  let options: { mcpServers?: Record<string, unknown> } | undefined;
  const stub = {
    ...sdk,
    query: (opts: { options: typeof options }) => {
      options = opts.options;
      const handle = {
        [Symbol.asyncIterator]: () => ({
          next: never,
        }),
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
      return handle;
    },
  };
  const session = new ClaudeSdkInteractiveSession('ias_mounts', params, logger);
  session.start(stub as unknown as Parameters<typeof session.start>[0], {
    spawnDepth: 1,
    concurrent: 3,
  });
  void session.close();
  return options?.mcpServers;
}

describe('ClaudeSdkInteractiveSession — the servers it opens with', () => {
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  it('mounts its own tools and every toolset, each under its server name', () => {
    const mounted = mcpServersOpenedWith(
      baseParams({
        sessionTools: server('rogo_target_chat', ['submit']),
        toolsets: [server('rogo-cr', ['explain_cr']), server('rogo-work', ['list_work_items'])],
      }),
    );
    expect(Object.keys(mounted ?? {})).toEqual(['rogo_target_chat', 'rogo-cr', 'rogo-work']);
  });

  it('with no toolsets, opens with its own server only, as before', () => {
    const mounted = mcpServersOpenedWith(
      baseParams({ sessionTools: server('rogo_target_chat', ['submit']) }),
    );
    expect(Object.keys(mounted ?? {})).toEqual(['rogo_target_chat']);
    expect(mcpServersOpenedWith(baseParams({}))).toBeUndefined();
  });

  it('a toolset alone is mounted too', () => {
    const mounted = mcpServersOpenedWith(baseParams({ toolsets: [server('rogo', ['run_audit'])] }));
    expect(Object.keys(mounted ?? {})).toEqual(['rogo']);
  });
});

describe('a headless run mounts no toolsets', () => {
  it('RunParams has no `toolsets`: a toolset needs a person, a headless run has none', () => {
    expectTypeOf<RunParams>().not.toHaveProperty('toolsets');
    expectTypeOf<AgentSessionParams>().toHaveProperty('toolsets');
  });
});
