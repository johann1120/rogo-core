// design-review-convergence 8.8 — the Claude Code headless runner honours `onTurnEnd` the way the
// ACP runner does: a follow-up is the next user message of the SAME SDK session (streaming input),
// end-of-turn follow-ups stop at `maxFollowUps`, and the deadline and turn-budget nudges are asked
// once each and folded into the running turn (priority `now`). Before it, the runner sent one
// string prompt and never asked `onTurnEnd`. Run over a stub SDK module whose `query()` reads the
// prompt queue the way the SDK does: one turn per user message, the session open until the queue
// ends.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  RunParams,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { createHeadlessHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  SdkMessage,
  SdkModule,
  SdkUserMessage,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';

const INIT = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' };

function assistant(text: string, tools: string[] = []): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: {
      content: [
        ...(text === '' ? [] : [{ type: 'text', text }]),
        ...tools.map((name, i) => ({
          type: 'tool_use',
          id: `${text}-${String(i)}`,
          name,
          input: {},
        })),
      ],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  };
}

// One assistant message as the SDK streams it: a single content block, under the API message id
// `id` that every message of the same model turn shares. `parent` marks a `Task` subagent's.
function streamed(
  id: string,
  block: { text: string } | { tool: string },
  parent: string | null = null,
): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    parent_tool_use_id: parent,
    message: {
      id,
      content: [
        'text' in block
          ? { type: 'text', text: block.text }
          : { type: 'tool_use', id: `${id}-${block.tool}`, name: block.tool, input: {} },
      ],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  };
}

function success(text: string, cost: number): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    stop_reason: 'end_turn',
    session_id: 'sdk-1',
    num_turns: 2,
    duration_ms: 1000,
    total_cost_usd: cost,
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

const MAX_TURNS = {
  type: 'result',
  subtype: 'error_max_turns',
  is_error: true,
  errors: [],
  session_id: 'sdk-1',
  num_turns: 3,
  duration_ms: 1000,
  total_cost_usd: 0.01,
  usage: { input_tokens: 100, output_tokens: 20 },
};

// A step of a scripted turn: a message the SDK emits, or a wait for a user message the runner
// folds into the running turn (priority `now`).
type Step = Record<string, unknown> | 'fold';

interface Received {
  content: string;
  priority: string | undefined;
}

// A string prompt: the first scripted turn, once.
// eslint-disable-next-line @typescript-eslint/require-await -- an async generator is the SDK's shape
async function* replayOnce(
  prompt: string,
  script: Step[][],
  received: Received[],
): AsyncGenerator<SdkMessage> {
  yield INIT;
  received.push({ content: prompt, priority: undefined });
  for (const step of script.shift() ?? []) {
    if (step !== 'fold') yield step as unknown as SdkMessage;
  }
}

// Streaming input: one scripted turn per user message off the queue, until the queue ends; a
// `fold` step waits for the message the runner folds into the running turn.
async function* replayQueue(
  prompt: AsyncIterable<SdkUserMessage>,
  script: Step[][],
  received: Received[],
): AsyncGenerator<SdkMessage> {
  yield INIT;
  const queue = prompt[Symbol.asyncIterator]();
  const take = async (): Promise<boolean> => {
    const next = await queue.next();
    if (next.done === true) return false;
    received.push({ content: next.value.message.content, priority: next.value.priority });
    return true;
  };
  while (await take()) {
    for (const step of script.shift() ?? []) {
      if (step === 'fold') await take();
      else yield step as unknown as SdkMessage;
    }
  }
}

// A stub SDK whose `query()` runs one scripted turn per user message off its prompt queue, and ends
// when the queue ends — the streaming-input contract. A string prompt replays the first turn once.
function conversationSdk(turns: Step[][]): {
  sdk: SdkModule;
  received: Received[];
  prompts: unknown[];
} {
  const received: Received[] = [];
  const prompts: unknown[] = [];
  const script = [...turns];
  const sdk: SdkModule = {
    query: ({ prompt }) => {
      prompts.push(prompt);
      const generator =
        typeof prompt === 'string'
          ? replayOnce(prompt, script, received)
          : replayQueue(prompt, script, received);
      return {
        [Symbol.asyncIterator]: () => generator,
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
  return { sdk, received, prompts };
}

const logger = {
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

const params: RunParams = {
  prompt: 'Plan the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  settingSources: [],
  correlationId: 'corr-1',
};

// An `onTurnEnd` that answers from a script and records every snapshot it was asked with.
function answering(answers: (string | null)[]): {
  onTurnEnd: (snapshot: TurnEndSnapshot) => Promise<string | null>;
  asked: TurnEndSnapshot[];
} {
  const asked: TurnEndSnapshot[] = [];
  const script = [...answers];
  return {
    asked,
    onTurnEnd: (snapshot) => {
      asked.push(snapshot);
      return Promise.resolve(script.shift() ?? null);
    },
  };
}

beforeEach(() => {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Claude Code headless runner’s follow-up turns', () => {
  it('sends a follow-up as the next user message of the same session, and ends when told none', async () => {
    const { sdk, received, prompts } = conversationSdk([
      [assistant('Submitting the plan.'), success('Submitting the plan.', 0.01)],
      [
        assistant('', ['mcp__release_plan__submit_release_plan']),
        assistant('Done.'),
        success('Done.', 0.03),
      ],
    ]);
    const check = answering(['Call the submit tool now.', null]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 3,
    });

    // One query — one session — fed both turns.
    expect(prompts).toHaveLength(1);
    expect(typeof prompts[0]).not.toBe('string');
    expect(received).toStrictEqual([
      { content: 'Plan the change.', priority: undefined },
      { content: 'Call the submit tool now.', priority: undefined },
    ]);
    expect(check.asked.map((snapshot) => [snapshot.trigger, snapshot.finalText])).toStrictEqual([
      ['end_turn', 'Submitting the plan.'],
      // The LAST prompt's text only.
      ['end_turn', 'Done.'],
    ]);
    // The second turn end sees the submit call the follow-up drew.
    expect(
      check.asked[1]?.turns.flatMap((turn) => turn.toolCalls.map((call) => call.name)),
    ).toContain('mcp__release_plan__submit_release_plan');
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('Done.');
    // Per-turn usage, round-trips and duration summed; the cost is the query's running total.
    expect(result.usage).toMatchObject({ inputTokens: 200, outputTokens: 40, totalTokens: 240 });
    expect(result.numTurns).toBe(4);
    expect(result.durationMs).toBe(2000);
    expect(result.totalCostUsd).toBe(0.03);
  });

  it('stops asking at maxFollowUps', async () => {
    const { sdk, received } = conversationSdk([
      [assistant('one'), success('one', 0.01)],
      [assistant('two'), success('two', 0.02)],
      [assistant('three'), success('three', 0.03)],
    ]);
    const check = answering(['again', 'again', 'again']);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 2,
    });
    expect(check.asked).toHaveLength(2);
    expect(received.map((message) => message.content)).toStrictEqual([
      'Plan the change.',
      'again',
      'again',
    ]);
    expect(result.followUps).toBe(2);
  });

  it('asks nothing after a turn that stopped at a cap', async () => {
    const { sdk } = conversationSdk([[assistant('still working'), MAX_TURNS]]);
    const check = answering(['more']);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 3,
    });
    expect(check.asked).toStrictEqual([]);
    expect(result.stopReason).toBe('max_turns');
    expect(result.followUps).toBe(0);
  });

  // one-citation-reader-and-shared-helpers 1.4: a null turn end that was the caller's own stop
  // (`hostStop`) ends the run `no_progress`, not `end_turn` — on the result and on its end line.
  it('ends `no_progress` when the caller stopped it, on the result and on harness.run.end', async () => {
    const { sdk } = conversationSdk([
      [assistant('one'), success('one', 0.01)],
      [assistant('two'), success('two', 0.02)],
    ]);
    const check = answering(['again', null]);
    const info = vi.mocked(logger.info);
    info.mockClear();
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 3,
      hostStop: () => (check.asked.length === 2 ? 'no_progress' : null),
    });
    expect(result.stopReason).toBe('no_progress');
    expect(result.followUps).toBe(1);
    const ends = info.mock.calls.filter((call) => call[1] === 'harness.run.end');
    expect(ends.map((call) => (call[0] as { stopReason?: unknown }).stopReason)).toStrictEqual([
      'no_progress',
    ]);
  });

  it('without onTurnEnd is the one string prompt it always was', async () => {
    const { sdk, prompts } = conversationSdk([[assistant('done'), success('done', 0.01)]]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run(params);
    expect(prompts).toStrictEqual(['Plan the change.']);
    expect(result.followUps).toBeUndefined();
    expect(result.usage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
  });

  it('asks the deadline nudge once, mid-turn, and folds it into the running turn', async () => {
    const { sdk, received } = conversationSdk([
      [
        assistant('Reading.', ['Read']),
        'fold',
        assistant('Submitting.'),
        success('Submitting.', 0.01),
      ],
    ]);
    const check = answering(['Time is almost up.', null]);
    const dispositions: string[] = [];
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      onFollowUpDisposition: (snapshot, disposition) => {
        dispositions.push(`${snapshot.trigger}:${disposition}`);
        return Promise.resolve();
      },
      maxFollowUps: 3,
      softDeadlineAt: Date.now() + 20,
    });
    expect(check.asked.map((snapshot) => snapshot.trigger)).toStrictEqual(['deadline', 'end_turn']);
    expect(received).toStrictEqual([
      { content: 'Plan the change.', priority: undefined },
      { content: 'Time is almost up.', priority: 'now' },
    ]);
    expect(result.followUps).toBe(1);
    expect(dispositions).toEqual(['deadline:sent']);
  });

  // On Claude `maxTurns` counts model turns, so the margin below it does too.
  it('asks the turn-budget nudge once, when the model turns reach softMaxTurns', async () => {
    const { sdk, received } = conversationSdk([
      [
        assistant('a', ['Read', 'Grep', 'Glob']),
        assistant('b', ['Read']),
        'fold',
        assistant('c', ['Read']),
        assistant('Submitting.'),
        success('Submitting.', 0.01),
      ],
    ]);
    const check = answering(['Submit what you have.', null]);
    await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 3,
      softMaxTurns: 2,
    });
    expect(check.asked.map((snapshot) => snapshot.trigger)).toStrictEqual([
      'turn_budget',
      'end_turn',
    ]);
    expect(received.at(1)).toStrictEqual({ content: 'Submit what you have.', priority: 'now' });
  });

  // CR-12 (2026-10-27): counted per assistant message, the nudge fired at 61 of 100 turns.
  it('counts a model turn once however many messages it streams as, and a subagent’s not at all', async () => {
    const turnBudgetAt: number[] = [];
    const { sdk, received } = conversationSdk([
      [
        // Model turn 1: a text message and a tool_use message, one message id.
        streamed('msg_1', { text: 'Delegating the search.' }),
        streamed('msg_1', { tool: 'Task' }),
        // The Task subagent's own turns: they do not advance the main agent's count.
        streamed('sub_1', { text: 'Searching.' }, 'msg_1-Task'),
        streamed('sub_1', { tool: 'Grep' }, 'msg_1-Task'),
        streamed('sub_2', { tool: 'Read' }, 'msg_1-Task'),
        streamed('sub_3', { text: 'Found it.' }, 'msg_1-Task'),
        // Model turn 2 — the budget: the nudge is asked here, after seven messages.
        streamed('msg_2', { text: 'Reading it.' }),
        streamed('msg_2', { tool: 'Read' }),
        'fold',
        streamed('msg_3', { text: 'Submitting.' }),
        success('Submitting.', 0.01),
      ],
    ]);
    const check = answering(['Submit what you have.', null]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: (snapshot) => {
        if (snapshot.trigger === 'turn_budget') turnBudgetAt.push(snapshot.turns.length);
        return check.onTurnEnd(snapshot);
      },
      maxFollowUps: 3,
      softMaxTurns: 2,
    });
    expect(check.asked.map((snapshot) => snapshot.trigger)).toStrictEqual([
      'turn_budget',
      'end_turn',
    ]);
    // Asked at the seventh message — the second model turn — not at the second message.
    expect(turnBudgetAt).toStrictEqual([7]);
    expect(received.at(1)).toStrictEqual({ content: 'Submit what you have.', priority: 'now' });
    // The per-message record the traces read is unchanged: one captured turn per message.
    expect(result.turns).toHaveLength(9);
  });

  it('does not nudge while the model turns stay under softMaxTurns, however many messages arrive', async () => {
    const { sdk, received } = conversationSdk([
      [
        streamed('msg_1', { text: 'Delegating.' }),
        streamed('msg_1', { tool: 'Task' }),
        streamed('sub_1', { tool: 'Grep' }, 'msg_1-Task'),
        streamed('sub_2', { tool: 'Read' }, 'msg_1-Task'),
        streamed('sub_3', { text: 'Done searching.' }, 'msg_1-Task'),
        streamed('msg_2', { text: 'Submitting.' }),
        streamed('msg_2', { tool: 'mcp__release_plan__submit_release_plan' }),
        success('Submitting.', 0.01),
      ],
    ]);
    const check = answering([null]);
    await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 3,
      softMaxTurns: 3,
    });
    expect(check.asked.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(received).toHaveLength(1);
  });
});

describe('through the headless host: the completion checks reach a Claude Code run', () => {
  it('the ready-for-review turn is the second prompt of the same session', async () => {
    const { sdk, received } = conversationSdk([
      [assistant('Submitted.'), success('Submitted.', 0.01)],
      [assistant('Confirmed.'), success('Confirmed.', 0.02)],
    ]);
    const payload = {
      documentConformance: [
        {
          documentId: 'checklists.side-effects',
          status: 'holds',
          items: [{ n: 1, status: 'holds', locator: 'P1' }],
        },
      ],
      replies: [],
    };
    const input = {
      spec: {
        contract: {
          serverName: 'release_plan',
          submitTool: 'submit_release_plan',
          answersObligations: {
            answersOf: (p: typeof payload) => p.documentConformance,
            contextOf: () => ({}),
          },
        },
        activityRole: 'planner',
      },
      context: {
        activityType: 'release_planner',
        stepParameters: { assuranceLevel: 2 },
        priorOutputs: {},
      },
      gateContext: {},
      outputSchema: '## Output schema',
      session: {
        sessionTools: { serverName: 'release_plan', tools: [] },
        tools: [],
        allowedTools: [],
        disallowedTools: [],
        state: { submitted: () => payload, rejections: () => [] },
      },
    } as unknown as ObtainInput;
    const host = createHeadlessHost(
      new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)),
      params,
    );
    await host.obtainSubmission(input);

    expect(received).toHaveLength(2);
    expect(received[1]?.content).toContain(
      'This goes to review next: `plan_review_l2` will check items `checklists.side-effects#1`.',
    );
    expect(host.lastRun().followUps).toBe(1);
    expect(host.lastRun().followUpChecks).toStrictEqual(['ready-for-review']);
  });
});

// 04-join-any-session (intended change): a run a person may step into always uses streaming input
// — only an open queue can take a note, and an interrupt ends it cleanly — even with nothing to
// ask at a turn end.
describe('a run a person may step into', () => {
  it('uses streaming input with no onTurnEnd, and ends when its one turn does', async () => {
    const { sdk, prompts, received } = conversationSdk([
      [assistant('Done.'), success('Done.', 0.01)],
    ]);
    const result = await new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk)).run({
      ...params,
      intervention: {
        shouldStop: () => false,
        onStepIn: vi.fn(),
        takeNote: () => null,
        onNote: vi.fn(),
      },
    });
    expect(typeof prompts[0]).not.toBe('string');
    expect(received).toEqual([{ content: 'Plan the change.', priority: undefined }]);
    expect(result.stopReason).toBe('end_turn');
    expect(result.followUps).toBe(0);
  });
});
