// A harness run tells its story in the logs (_plans/run-logging/run-logging-and-error-handling.md,
// Area 3): a scripted run writes its start, the session it opened, each prompt, each tool call,
// each submit — a refused one at warn with the gate's words, an accepted one at info — and its
// end, in that order, every line carrying the run's ids. The ids come from the run's frame, which
// the logger's mixin writes, so the lines are read off the real logger's stream.

import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { getLogger } from '../../../src/logger.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { stubSdk } from '../../_helpers/claude-sdk-streams.js';

type Line = Record<string, unknown> & { msg: string; level: string };

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

const NARRATIVE = new Set([
  'harness.run.start',
  'harness.run.session_opened',
  'harness.run.prompt',
  'harness.run.tool',
  'harness.run.submit',
  'harness.run.end',
]);

function narrative(): Line[] {
  return lines.filter((line) => NARRATIVE.has(line.msg));
}

const decisionContext = {
  runKey: 'ar-narrative',
  activityRecordId: 'ar-narrative',
  activityType: 'design_review_l2',
  phaseGoal: null,
  changeRequestId: 'cr-narrative',
  repositoryId: null,
  customerId: null,
  clientId: null,
};

const SUBMIT = 'submit_review';

const noop = (): undefined => undefined;

// A submit the gate refuses once, then accepts.
function submitTool(): SessionToolServer {
  let calls = 0;
  return {
    serverName: 'review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit the review.',
        inputSchema: { verdict: z.unknown() },
        handler: () => {
          calls += 1;
          if (calls === 1) {
            return Promise.reject(new Error(`${SUBMIT} schema invalid — verdict: expected object`));
          }
          return Promise.resolve({ content: [{ type: 'text' as const, text: 'accepted' }] });
        },
      },
    ],
  };
}

// An SDK assistant message, and the tool result that answers one.
function assistant(content: unknown[]): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: { content, usage: { input_tokens: 100, output_tokens: 20 } },
  };
}

function toolResult(id: string, text: string, isError: boolean): Record<string, unknown> {
  return {
    type: 'user',
    session_id: 'sdk-1',
    message: {
      content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }],
    },
  };
}

describe('an ACP run tells its story', () => {
  let host: SessionToolHttpHost;
  beforeAll(async () => {
    host = new SessionToolHttpHost({
      warn: noop,
      info: noop,
      error: noop,
      debug: noop,
    } as unknown as pino.Logger);
    await host.start();
  });
  afterAll(async () => {
    await host.close();
  });

  const profile: LaunchProfile = {
    id: 'fake',
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map(),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
  };

  it('start, session, prompt, tool, refused and accepted submit, end — in order, each with the ids', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'Read src/app.ts', tool: 'read' },
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'pass' } },
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: { pass: true } } },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const runner = new AcpHeadlessRunner(
      {
        profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      getLogger(),
    );
    const params: RunParams = {
      prompt: 'review the change',
      cwd: '/data/worktrees/cr-narrative',
      model: 'ollama/qwen3.8:27b',
      permissionMode: 'bypassPermissions',
      authMode: 'none',
      correlationId: 'corr-narrative',
      decisionContext,
      sessionTools: submitTool(),
      submitTool: SUBMIT,
    };
    const result = await runner.run(params);

    const story = narrative();
    expect(story.map((line) => line.msg)).toStrictEqual([
      'harness.run.start',
      'harness.run.session_opened',
      'harness.run.prompt',
      'harness.run.tool',
      'harness.run.tool',
      'harness.run.submit',
      'harness.run.tool',
      'harness.run.submit',
      'harness.run.end',
    ]);
    for (const line of story) {
      expect(line).toMatchObject({
        correlationId: 'corr-narrative',
        changeRequestId: 'cr-narrative',
        activityRecordId: 'ar-narrative',
        harness: 'fake',
      });
    }
    // Every line after the session opened names it.
    for (const line of story.slice(1)) expect(line['sessionId']).toBe(result.sessionId);

    const [, opened, prompt, read, , refused, , accepted, end] = story;
    expect(opened).toMatchObject({ level: 'info', resumed: false, forked: false });
    expect(prompt).toMatchObject({ level: 'debug', kind: 'initial', bytes: 17 });
    expect(read).toMatchObject({ level: 'debug', outcome: 'ok' });
    expect(typeof read?.['inputBytes']).toBe('number');
    expect(refused).toMatchObject({
      level: 'warn',
      submitTool: SUBMIT,
      accepted: false,
      rejectedStreak: 1,
      submits: 1,
    });
    expect(String(refused?.['refusal'])).toContain('expected object');
    expect(accepted).toMatchObject({
      level: 'info',
      accepted: true,
      rejectedStreak: 0,
      submits: 2,
    });
    expect(end).toMatchObject({ level: 'info', stopReason: 'end_turn', submits: 2 });
    expect(end).toHaveProperty('inputTokens');
    expect(end).toHaveProperty('finalTextBytes');
    expect(lines.find((line) => line.msg === 'harness.run.start')).toMatchObject({
      promptBytes: 17,
    });
  });
});

describe('a Claude Code run tells its story', () => {
  beforeEach(() => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const STREAM = [
    { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' },
    assistant([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }]),
    toolResult('t1', 'file text', false),
    assistant([{ type: 'tool_use', id: 't2', name: `mcp__review__${SUBMIT}`, input: { v: 1 } }]),
    toolResult('t2', 'verdict: expected object', true),
    assistant([{ type: 'tool_use', id: 't3', name: `mcp__review__${SUBMIT}`, input: { v: {} } }]),
    toolResult('t3', 'accepted', false),
    {
      type: 'result',
      subtype: 'success',
      session_id: 'sdk-1',
      result: 'done',
      num_turns: 3,
      duration_ms: 1200,
      total_cost_usd: 0.01,
      usage: { input_tokens: 300, output_tokens: 60 },
    },
  ];

  it('start, tool, refused and accepted submit, end — in order, each with the ids', async () => {
    const runner = new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(stubSdk(STREAM)));
    await runner.run({
      prompt: 'review the change',
      cwd: '/data/worktrees/cr-narrative',
      model: 'claude-sonnet-5-5',
      permissionMode: 'bypassPermissions',
      authMode: 'subscription',
      settingSources: [],
      correlationId: 'corr-narrative',
      decisionContext,
      submitTool: SUBMIT,
    });

    const story = narrative();
    expect(story.map((line) => line.msg)).toStrictEqual([
      'harness.run.start',
      'harness.run.tool',
      'harness.run.tool',
      'harness.run.submit',
      'harness.run.tool',
      'harness.run.submit',
      'harness.run.end',
    ]);
    for (const line of story) {
      expect(line).toMatchObject({
        correlationId: 'corr-narrative',
        changeRequestId: 'cr-narrative',
        activityRecordId: 'ar-narrative',
        harness: 'claude_code',
      });
    }
    const [start, read, , refused, , accepted, end] = story;
    expect(start).toMatchObject({ promptBytes: 17 });
    expect(read).toMatchObject({ level: 'debug', tool: 'Read', outcome: 'ok', sessionId: 'sdk-1' });
    expect(refused).toMatchObject({ level: 'warn', accepted: false, rejectedStreak: 1 });
    expect(String(refused?.['refusal'])).toContain('expected object');
    expect(accepted).toMatchObject({ level: 'info', accepted: true, submits: 2 });
    expect(end).toMatchObject({
      level: 'info',
      stopReason: 'end_turn',
      inputTokens: 300,
      outputTokens: 60,
      finalTextBytes: 4,
    });
  });

  it('claude.run.error keeps the result’s own error text as evidence', async () => {
    const runner = new ClaudeAgentSdkRunner(getLogger(), () =>
      Promise.resolve(
        stubSdk([
          { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' },
          {
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            session_id: 'sdk-1',
            errors: ['tool host crashed: ECONNRESET'],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        ]),
      ),
    );
    await runner
      .run({
        prompt: 'x',
        cwd: '/wt',
        model: 'claude-sonnet-5-5',
        authMode: 'subscription',
        settingSources: [],
        decisionContext,
      })
      .catch(() => null);
    const line = lines.find((l) => l.msg === 'claude.run.error');
    expect(line).toMatchObject({
      level: 'warn',
      subtype: 'error_during_execution',
      changeRequestId: 'cr-narrative',
    });
    expect(String(line?.['evidence'])).toContain('tool host crashed: ECONNRESET');
  });
});
