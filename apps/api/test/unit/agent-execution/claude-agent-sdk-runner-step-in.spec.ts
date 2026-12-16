// 04-join-any-session — the Claude Code headless runner with a person watching and stepping in.
// Run over a stub SDK module: its `query()` plays a script of SDK messages, and its in-process
// tool host calls Rogo's handlers as the real one does.
//
// Watching: every tool call the model makes — a native one (Read) and Rogo's in-process one —
// reaches the run's thread live by its `toolUseId`, its result beside it, none of them twice;
// what a handler emits of its own goes too.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  RunParams,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionEventBody } from '../../../src/agent-execution/core/ports/session-tools.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import type {
  SdkMessage,
  SdkModule,
  SdkToolResult,
  SdkUserMessage,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { TestRunInterventions } from '../../_helpers/store-interventions.js';

const INIT = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' };

function assistant(
  text: string,
  tools: { id: string; name: string; input?: Record<string, unknown> }[] = [],
): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: {
      content: [
        ...(text === '' ? [] : [{ type: 'text', text }]),
        ...tools.map((tool) => ({
          type: 'tool_use',
          id: tool.id,
          name: tool.name,
          input: tool.input ?? {},
        })),
      ],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  };
}

function toolResults(...ids: string[]): Record<string, unknown> {
  return {
    type: 'user',
    session_id: 'sdk-1',
    message: {
      role: 'user',
      content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: `result ${id}` })),
    },
  };
}

function success(text: string): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: 'sdk-1',
    num_turns: 1,
    duration_ms: 10,
    total_cost_usd: 0.01,
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

// A scripted SDK: each item a message it emits, or a function it runs at that point — a tool's
// handler being called, as the SDK's in-process host calls it; a model request held until the
// runner interrupts it; the next user message read off the prompt queue.
interface StepCtx {
  readonly tools: Map<string, ToolHandler>;
  readonly interrupted: Promise<void>;
  readonly next: () => Promise<SdkUserMessage | null>;
}
type Step = Record<string, unknown> | ((ctx: StepCtx) => Promise<void>);
type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<SdkToolResult>;

function scriptedSdk(steps: Step[]): { sdk: SdkModule; interrupts: () => number } {
  const tools = new Map<string, ToolHandler>();
  let interrupts = 0;
  const hold: { release?: () => void } = {};
  const interrupted = new Promise<void>((resolve) => {
    hold.release = resolve;
  });
  const sdk: SdkModule = {
    query: ({ prompt }) => {
      async function* play(): AsyncGenerator<SdkMessage> {
        yield INIT;
        const queue = typeof prompt === 'string' ? null : prompt[Symbol.asyncIterator]();
        const next = async (): Promise<SdkUserMessage | null> => {
          const item = await queue?.next();
          return item === undefined || item.done === true ? null : item.value;
        };
        await next();
        for (const step of steps) {
          if (typeof step === 'function') await step({ tools, interrupted, next });
          else yield step as unknown as SdkMessage;
        }
      }
      const generator = play();
      return {
        [Symbol.asyncIterator]: () => generator,
        interrupt: () => {
          interrupts += 1;
          hold.release?.();
          return Promise.resolve();
        },
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: (name, _description, _schema, handler) => {
      tools.set(name, handler);
      return {};
    },
  };
  return { sdk, interrupts: () => interrupts };
}

const logger = {
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

const params: RunParams = {
  prompt: 'Design the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  settingSources: [],
  correlationId: 'corr-1',
};

// A contract server whose submit handler emits an event of its own — and a tool step, which the
// runner must not pass on (the fold tells every call).
function contractServer(): SessionToolServer {
  return {
    serverName: 'rogo_solution_design',
    tools: [
      {
        name: 'submit_design',
        description: 'submit',
        inputSchema: { reason: z.string() },
        handler: (_input, ctx) => {
          ctx.emitEvent({
            kind: 'deliverable.drafted',
            actor: 'agent',
            refId: 'draft-1',
            deliverableType: 'design',
            version: 1,
            changed: ['C1'],
          });
          ctx.emitEvent({
            kind: 'tool.started',
            actor: 'agent',
            refId: ctx.callId,
            toolName: 'submit_design',
            category: 'exec',
            label: 'submit',
          });
          return Promise.resolve({ accepted: true });
        },
      },
    ],
  };
}

const SUBMIT = 'mcp__rogo_solution_design__submit_design';

beforeEach(() => {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Claude Code headless runner, watched', () => {
  it('a native Read appears live with its result beside a contract-tool call, none doubled', async () => {
    const { sdk } = scriptedSdk([
      assistant('Reading first.', [
        { id: 'toolu_read', name: 'Read', input: { file_path: 'src/a.ts' } },
        { id: 'toolu_submit', name: SUBMIT, input: { reason: 'r' } },
      ]),
      async ({ tools }) => {
        await tools.get('submit_design')?.({ reason: 'r' }, {});
      },
      toolResults('toolu_read', 'toolu_submit'),
      assistant('Submitted.'),
      success('Submitted.'),
    ]);
    const events: SessionEventBody[] = [];
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      sessionTools: contractServer(),
      onEvent: (body) => events.push(body),
    });

    expect(result.stopReason).toBe('end_turn');
    expect(
      events.map((e) => [e.kind, 'refId' in e ? e.refId : null, 'label' in e ? e.label : null]),
    ).toEqual([
      ['agent.text', 'turn-1', null],
      ['tool.started', 'toolu_read', 'Read src/a.ts'],
      ['tool.started', 'toolu_submit', SUBMIT],
      ['deliverable.drafted', 'draft-1', null],
      ['tool.ended', 'toolu_read', null],
      ['tool.ended', 'toolu_submit', null],
      ['agent.text', 'turn-2', null],
    ]);
    const readEnded = events.find((e) => e.kind === 'tool.ended' && e.refId === 'toolu_read');
    expect(readEnded).toMatchObject({ outcome: 'ok', summary: 'result toolu_read' });
  });

  it('a run nobody watches emits nothing and runs as before', async () => {
    const { sdk } = scriptedSdk([
      assistant('', [{ id: 'toolu_read', name: 'Read' }]),
      toolResults('toolu_read'),
      success('Done.'),
    ]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run(params);
    expect(result.turns[0]?.toolCalls[0]).toMatchObject({
      toolUseId: 'toolu_read',
      resultSummary: 'result toolu_read',
    });
  });
});

// ── Stopping (04, "Stopping a running run") ─────────────────────────────────

const CR = 'cr-1';
const SLOT = 'design--solution_architect/cycle-1';
const STEP_IN = { stepInId: 'si-1', by: 'ann', at: '2026-10-19T00:00:00.000Z' };

function watched() {
  const interventions = new TestRunInterventions();
  const watch = interventions.watch(CR, SLOT);
  return { interventions, watch };
}

describe('the Claude Code headless runner, stepped into', () => {
  it('stops after the last tool result, never while the tool is pending: one interrupt, no turn end', async () => {
    const { interventions, watch } = watched();
    const { sdk, interrupts } = scriptedSdk([
      assistant('Reading.', [{ id: 'toolu_read', name: 'Read' }]),
      // The person steps in while Read is still pending.
      async () => {
        await interventions.request(CR, SLOT, STEP_IN);
      },
      toolResults('toolu_read'),
      assistant('Never folded.', [{ id: 'toolu_bash', name: 'Bash' }]),
      success('Never.'),
    ]);
    const onTurnEnd = vi.fn(() => Promise.resolve(null));
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      intervention: watch,
      onTurnEnd,
      maxFollowUps: 3,
    });
    watch.stop();

    expect(result.stopReason).toBe('stepped_in');
    expect(interrupts()).toBe(1);
    // The pending Read finished with its result; nothing after the stop was folded.
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]?.toolCalls[0]).toMatchObject({
      toolUseId: 'toolu_read',
      resultSummary: 'result toolu_read',
    });
    expect(onTurnEnd).not.toHaveBeenCalled();
  });

  it('a held model request with no tool pending is interrupted at once, not at its next message', async () => {
    const { interventions, watch } = watched();
    const { sdk, interrupts } = scriptedSdk([
      assistant('Thinking about it.'),
      // A slow model request: nothing comes until the runner interrupts it.
      async ({ interrupted }) => {
        await interrupted;
      },
      { ...success(''), subtype: 'error_during_execution', is_error: true },
    ]);
    const running = new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      intervention: watch,
    });
    await new Promise((r) => setTimeout(r, 20));
    await interventions.request(CR, SLOT, STEP_IN);
    const result = await running;
    watch.stop();
    expect(interrupts()).toBe(1);
    expect(result.stopReason).toBe('stepped_in');
  });

  it('a step-in the host does not let stop (a submit was accepted) leaves the turn end asked', async () => {
    const { sdk, interrupts } = scriptedSdk([assistant('Submitting.'), success('Submitting.')]);
    const onTurnEnd = vi.fn(() => Promise.resolve(null));
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      intervention: {
        shouldStop: () => false,
        onStepIn: (listener) => {
          listener();
        },
        takeNote: () => null,
        onNote: vi.fn(),
      },
      onTurnEnd,
      maxFollowUps: 3,
    });
    expect(result.stopReason).toBe('end_turn');
    expect(interrupts()).toBe(0);
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
  });

  it('a note is pushed into the running turn with priority now', async () => {
    const { interventions, watch } = watched();
    const received: SdkUserMessage[] = [];
    const { sdk } = scriptedSdk([
      assistant('Working.', [{ id: 'toolu_read', name: 'Read' }]),
      async ({ next }) => {
        await interventions.pushNote(CR, SLOT, {
          text: 'use the old table',
          by: 'ann',
          byName: 'Ann',
          at: 't',
        });
        const note = await next();
        if (note !== null) received.push(note);
      },
      toolResults('toolu_read'),
      success('Done.'),
    ]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      intervention: watch,
    });
    watch.stop();
    expect(result.stopReason).toBe('end_turn');
    expect(received).toMatchObject([
      {
        type: 'user',
        priority: 'now',
        message: {
          role: 'user',
          content: 'A note from Ann, who has been looking at your run: use the old table',
        },
      },
    ]);
  });
});
