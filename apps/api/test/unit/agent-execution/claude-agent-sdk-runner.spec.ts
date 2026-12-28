// G1 — the batch runner used to throw away tool inputs, tool results, and
// per-turn usage. These assert foldSdkMessages now captures all of it: assistant
// text, tool_use name + input, the matched tool_result, and per-turn tokens.
// Then the runner over recorded SDK streams: how each one ends.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  ClaudeAgentSdkRunner,
  foldSdkMessages,
  type SdkMessage,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { getLogger } from '../../../src/logger.js';
import { CLAUDE_PROCESS_EXIT, CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';

const PARAMS: RunParams = {
  prompt: 'do the thing',
  cwd: '/data/wt/cr-1',
  model: 'claude-sonnet-4-5',
  authMode: 'subscription',
};

const silentLogger = {
  warn: () => {
    /* no-op */
  },
};

describe('foldSdkMessages (G1 per-turn capture)', () => {
  it('captures assistant text, tool_use name+input, matched result, and per-turn usage', () => {
    const messages: SdkMessage[] = [
      { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-4-5' },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'I will edit the file.' },
            {
              type: 'tool_use',
              id: 't1',
              name: 'Edit',
              input: { file_path: 'src/a.ts', old: 'x' },
            },
          ],
          usage: { input_tokens: 120, output_tokens: 40 },
        },
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'edited a.ts', is_error: false },
          ],
        },
      },
      { type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.02, num_turns: 1 },
    ];

    const acc = foldSdkMessages(messages, PARAMS, silentLogger);

    expect(acc.sessionId).toBe('sdk-1');
    expect(acc.stopReason).toBe('end_turn');
    expect(acc.turns).toHaveLength(1);
    const turn = acc.turns[0];
    if (!turn) throw new Error('expected one captured turn');
    expect(turn.text).toBe('I will edit the file.');
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.toolCalls[0]).toMatchObject({
      toolUseId: 't1',
      name: 'Edit',
      input: { file_path: 'src/a.ts', old: 'x' },
      resultSummary: 'edited a.ts',
      isError: false,
    });
    expect(turn.usage).toEqual({
      inputTokens: 120,
      outputTokens: 40,
      totalTokens: 160,
      cachedInputTokens: 0,
    });
  });

  it('marks a tool_result error on its originating call', () => {
    const messages: SdkMessage[] = [
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'ls' } }],
        },
      },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 't9', content: 'boom', is_error: true }],
        },
      },
      { type: 'result', subtype: 'success' },
    ];

    const acc = foldSdkMessages(messages, PARAMS, silentLogger);
    const call = acc.turns[0]?.toolCalls[0];
    expect(call?.isError).toBe(true);
    expect(call?.resultSummary).toBe('boom');
  });

  // cr-test-pipeline-latency Phase 1 — `input_tokens` is the UNCACHED input
  // alone. With the Agent SDK's prompt cache warm, a 100k-token prompt reports
  // single digits there, which made every measurement of context size read as
  // near-zero. `inputTokens` is the whole prefill.
  it('counts cache reads and cache writes as input tokens', () => {
    const acc = foldSdkMessages(
      [
        {
          type: 'assistant',
          message: {
            content: [{ type: 'text', text: 'done' }],
            usage: {
              input_tokens: 12,
              output_tokens: 40,
              cache_read_input_tokens: 98_000,
              cache_creation_input_tokens: 2000,
            },
          },
        },
        { type: 'result', subtype: 'success' },
      ],
      PARAMS,
      silentLogger,
    );
    expect(acc.turns[0]?.usage).toEqual({
      inputTokens: 100_012,
      outputTokens: 40,
      totalTokens: 100_052,
      cachedInputTokens: 100_000,
    });
  });

  it('reports max_turns as a soft stop', () => {
    const acc = foldSdkMessages(
      [{ type: 'result', subtype: 'error_max_turns' }],
      PARAMS,
      silentLogger,
    );
    expect(acc.stopReason).toBe('max_turns');
  });
});

// The runner over one recorded stream; `process_exit` dies under it after init.
function runnerOver(stream: string, seen?: (options: Record<string, unknown>) => void) {
  const sdk =
    stream === 'process_exit'
      ? stubSdk(CLAUDE_STREAMS['success']?.slice(0, 1) ?? [], seen, CLAUDE_PROCESS_EXIT)
      : stubSdk(new Map(Object.entries(CLAUDE_STREAMS)).get(stream) ?? [], seen);
  return new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(sdk));
}

// The runner over recorded SDK streams (test/_helpers/claude-sdk-streams.ts): per stream, how the
// run ends — the stop reason of a run that returns, the class of one that throws.
describe('ClaudeAgentSdkRunner over recorded streams', () => {
  beforeEach(() => {
    // The run reaches the stream only with the subscription's token set.
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const RECORDED: RunParams = {
    prompt: 'Review the change.',
    cwd: '/data/worktrees/cr-1',
    systemPromptAppend: 'You review code.',
    model: 'claude-sonnet-5-5',
    maxTurns: 100,
    effort: 'high',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    settingSources: [],
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  };

  it('restricts repository questions to the checkout and supplied servers', async () => {
    let options: Record<string, unknown> = {};
    await runnerOver('success', (o) => {
      options = o;
    }).run({ ...RECORDED, subscription: { holder: 'question', leaseKind: 'question' } });
    expect(options).toMatchObject({
      strictMcpConfig: true,
      settings: { permissions: { blockReadsOutsideWorkingDirectories: true } },
    });
  });

  it('starts the SDK with the run’s model, effort, caps, tools and the appended system prompt', async () => {
    let options: Record<string, unknown> = {};
    await runnerOver('success', (o) => {
      options = o;
    }).run(RECORDED);
    expect(options).toMatchObject({
      cwd: '/data/worktrees/cr-1',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      maxTurns: 100,
      permissionMode: 'bypassPermissions',
      settingSources: [],
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'You review code.' },
    });
  });

  it.each([
    ['success', 'end_turn', false],
    ['overage', 'end_turn', true],
    ['max_turns', 'max_turns', undefined],
    ['budget', 'budget', undefined],
  ] as const)('%s returns, stopped on %s', async (stream, stopReason, overage) => {
    const result = await runnerOver(stream).run(RECORDED);
    expect(result.stopReason).toBe(stopReason);
    expect(result.sessionId).toBe('sdk-1');
    expect(result.planUsage?.overage).toBe(overage);
  });

  it.each([
    ['error_during_execution', 'unknown'],
    ['usage_limit', 'exhausted'],
    ['auth', 'auth'],
    ['overloaded', 'server_error'],
    ['server_error', 'server_error'],
    ['invalid_request', 'bad_request'],
    ['process_exit', 'unreachable'],
  ] as const)('%s throws a HeadlessRunError of class %s', async (stream, errorClass) => {
    const thrown = await runnerOver(stream)
      .run(RECORDED)
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(HeadlessRunError);
    expect((thrown as HeadlessRunError).errorClass).toBe(errorClass);
  });

  it('says when a plan that ran out resets, and names the process that died', async () => {
    const exhausted = (await runnerOver('usage_limit')
      .run(RECORDED)
      .catch((error: unknown) => error)) as HeadlessRunError;
    expect(exhausted.resetsAt).toEqual(new Date('2026-10-03T07:40:00.000Z'));
    const died = (await runnerOver('process_exit')
      .run(RECORDED)
      .catch((error: unknown) => error)) as HeadlessRunError;
    expect(died.message).toBe(CLAUDE_PROCESS_EXIT);
  });
});
