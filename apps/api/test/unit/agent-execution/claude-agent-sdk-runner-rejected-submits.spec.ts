// one-citation-reader-and-shared-helpers 1.5 / 1.6(c) — headless Claude stops at the
// rejected-submit ceiling (`maxRejectedSubmits`) exactly as the ACP runner does
// (`acp-headless-runner-rejected-submits.spec.ts`): on the same streak (an accepted submit resets
// it), with the same stop reason, the same `harness.run.cap_reached` line, and never a follow-up
// after it. Before, the runner kept the streak and only logged it: a Claude run refused on every
// submit ran on to `maxTurns` or its budget, and the engine named that ceiling instead.
//
// Run over a scripted SDK whose model keeps calling the submit tool. An interrupt ends the running
// turn as the CLI ends it — an `error_during_execution` result carrying what the turn spent — and
// the query ends once the prompt queue does (`claude-agent-sdk-runner-step-in.spec.ts`'s shape).

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  CarriedItemRefusalError,
  GateDefectError,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { createHeadlessHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  SdkMessage,
  SdkModule,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { CLAUDE_PROCESS_EXIT } from '../../_helpers/claude-sdk-streams.js';
import { framedLogger } from '../../_helpers/framed-logger.js';

const SUBMIT_TOOL = 'submit_design';
const SUBMIT = `mcp__solution_design__${SUBMIT_TOOL}`;
const REFUSAL = `${SUBMIT_TOOL} schema invalid — assumptions: expected object, received string`;

const INIT = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' };

// One model turn calling the submit tool (its own API message id, so each is a model turn).
function submitCall(n: number): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: {
      id: `msg_${String(n)}`,
      content: [{ type: 'tool_use', id: `toolu_${String(n)}`, name: SUBMIT, input: { n } }],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  };
}

// The gate's answer to submit `n`, as the SDK hands a tool result back.
function answer(n: number, outcome: 'refused' | 'accepted'): Record<string, unknown> {
  return {
    type: 'user',
    session_id: 'sdk-1',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: `toolu_${String(n)}`,
          content: outcome === 'refused' ? REFUSAL : 'accepted',
          is_error: outcome === 'refused',
        },
      ],
    },
  };
}

// A turn of submits, each answered in order, ending on its own `success` result.
function submitting(...outcomes: ('refused' | 'accepted')[]): Record<string, unknown>[] {
  return [
    ...outcomes.flatMap((outcome, i) => [submitCall(i + 1), answer(i + 1, outcome)]),
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Done.',
      stop_reason: 'end_turn',
      session_id: 'sdk-1',
      num_turns: outcomes.length,
      duration_ms: 1000,
      total_cost_usd: 0.05,
      usage: { input_tokens: 500, output_tokens: 100 },
    },
  ];
}

// What the CLI writes when an interrupt ends the running turn: an error result with the turn's spend.
const INTERRUPTED = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  errors: [],
  session_id: 'sdk-1',
  num_turns: 3,
  duration_ms: 900,
  total_cost_usd: 0.03,
  usage: { input_tokens: 300, output_tokens: 60 },
};

// A scripted SDK: one turn per user message off the prompt queue (a string prompt: the first turn,
// once), until the queue ends. An interrupt ends the running turn with `INTERRUPTED` — or, with
// `onInterrupt: 'throw'`, the stream dies as a killed CLI's does.
function scriptedSdk(
  turns: Record<string, unknown>[][],
  onInterrupt: 'result' | 'throw' = 'result',
  beforeYield?: (item: Record<string, unknown>) => Promise<void>,
): { sdk: SdkModule; interrupts: () => number; prompts: unknown[]; userMessages: () => number } {
  let interrupts = 0;
  let userMessages = 0;
  const prompts: unknown[] = [];
  const sdk: SdkModule = {
    query: ({ prompt }) => {
      prompts.push(prompt);
      async function* play(): AsyncGenerator<SdkMessage> {
        yield INIT;
        const queue = typeof prompt === 'string' ? null : prompt[Symbol.asyncIterator]();
        const take = async (): Promise<boolean> => {
          if (queue === null) return userMessages++ === 0;
          const next = await queue.next();
          if (next.done === true) return false;
          userMessages += 1;
          return true;
        };
        while (await take()) {
          const before = interrupts;
          for (const item of turns.shift() ?? []) {
            await beforeYield?.(item);
            yield item as unknown as SdkMessage;
            if (interrupts > before) {
              if (onInterrupt === 'throw') throw new Error(CLAUDE_PROCESS_EXIT);
              yield INTERRUPTED;
              break;
            }
          }
        }
      }
      const generator = play();
      return {
        [Symbol.asyncIterator]: () => generator,
        interrupt: () => {
          interrupts += 1;
          return Promise.resolve();
        },
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
  return { sdk, interrupts: () => interrupts, prompts, userMessages: () => userMessages };
}

// A logger that keeps every call, and what was said at one level under one message.
function logged() {
  const info = vi.fn();
  const warn = vi.fn();
  const logger = framedLogger({ info, warn, error: vi.fn(), debug: vi.fn() });
  const levels = new Map([
    ['info', info],
    ['warn', warn],
  ]);
  const said = (level: 'info' | 'warn', msg: string) =>
    (levels.get(level)?.mock.calls ?? [])
      .filter((call) => call[1] === msg)
      .map((call) => call[0] as Record<string, unknown>);
  return { logger, said };
}

// A run that names no submit tool and no step: what the host is handed, and the uncapped case.
const base: RunParams = {
  prompt: 'Design the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  maxTurns: 100,
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  settingSources: [],
  correlationId: 'corr-1',
};

const params: RunParams = {
  ...base,
  submitTool: SUBMIT_TOOL,
  decisionContext: {
    runKey: 'rec-1',
    activityRecordId: 'rec-1',
    activityType: 'solution_architect',
    phaseGoal: null,
    changeRequestId: 'cr-1',
    repositoryId: null,
    customerId: null,
    clientId: null,
  },
};

function runner(sdk: SdkModule, logger: Logger): ClaudeAgentSdkRunner {
  return new ClaudeAgentSdkRunner(logger, () => Promise.resolve(sdk));
}

function submitCalls(result: { turns: { toolCalls: { name: string; isError?: boolean }[] }[] }) {
  return result.turns.flatMap((turn) => turn.toolCalls).filter((call) => call.name === SUBMIT);
}

beforeEach(() => {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('headless Claude at the rejected-submit ceiling', () => {
  it('a typed gate defect wins on the third refusal before the generic rejected-submit cap', async () => {
    const { logger, said } = logged();
    let hosted: ((args: Record<string, unknown>) => Promise<unknown>) | undefined;
    let calls = 0;
    const fixture = scriptedSdk(
      [submitting('refused', 'refused', 'refused', 'refused')],
      'result',
      async (item) => {
        if (item['type'] === 'user') await hosted?.({});
      },
    );
    fixture.sdk.tool = ((
      _name: string,
      _description: string,
      _schema: unknown,
      handler: typeof hosted,
    ) => {
      hosted = handler;
      return {};
    }) as SdkModule['tool'];
    const result = await runner(fixture.sdk, logger).run({
      ...params,
      maxRejectedSubmits: 1,
      sessionTools: {
        serverName: 'solution_design',
        tools: [
          {
            name: SUBMIT_TOOL,
            description: 'Submit.',
            inputSchema: {},
            handler: () => {
              calls += 1;
              return Promise.reject(
                calls === 3
                  ? new GateDefectError({
                      code: 'doc_unknown_id',
                      field: 'documentConformance',
                      key: 'documentId',
                      id: 'rule.old',
                    })
                  : new CarriedItemRefusalError('Repair this submission.', {
                      code: 'doc_unknown_id',
                      field: 'documentConformance',
                      key: 'documentId',
                      id: 'rule.old',
                    }),
              );
            },
          },
        ],
      },
    });
    expect(result.stopReason).toBe('gate_defect');
    expect(calls).toBe(3);
    expect(fixture.interrupts()).toBe(1);
    expect(said('warn', 'harness.run.cap_reached')).toEqual([]);
    expect(said('warn', 'harness.run.gate_defect')).toHaveLength(1);
  });

  it('stops at the ceiling: the third refusal in a row interrupts the turn, and nothing follows it', async () => {
    const { logger, said } = logged();
    const { sdk, interrupts, userMessages } = scriptedSdk([
      submitting('refused', 'refused', 'refused', 'refused', 'refused'),
    ]);
    const onTurnEnd = vi.fn(() => Promise.resolve('Submit it again.'));
    const result = await runner(sdk, logger).run({
      ...params,
      maxRejectedSubmits: 3,
      onTurnEnd,
      maxFollowUps: 3,
    });

    // Named apart from max_turns and budget: the one cause where raising a cap is the wrong answer.
    expect(result.stopReason).toBe('rejected_submits');
    expect(interrupts()).toBe(1);
    // It stopped AT the ceiling: the fourth submit was never made, and no follow-up was asked.
    expect(submitCalls(result)).toHaveLength(3);
    expect(onTurnEnd).not.toHaveBeenCalled();
    expect(userMessages()).toBe(1);
    expect(result.followUps).toBe(0);
    // The refusals stay on the captured turns, where the engine's failure message reads them.
    expect(submitCalls(result).at(-1)).toMatchObject({ isError: true, resultSummary: REFUSAL });
    // What the interrupted turn spent is the run's: its result was folded, not dropped.
    expect(result.totalCostUsd).toBe(0.03);
    expect(result.usage).toMatchObject({ inputTokens: 300, outputTokens: 60 });

    // The line every harness says a ceiling on, once, with the ACP runner's fields.
    expect(said('warn', 'harness.run.cap_reached')).toStrictEqual([
      expect.objectContaining({
        harness: 'claude_code',
        changeRequestId: 'cr-1',
        activityRecordId: 'rec-1',
        sessionId: 'sdk-1',
        cap: 'rejected_submits',
        rejectedSubmits: 3,
        maxRejectedSubmits: 3,
        maxTurns: 100,
        turns: 3,
      }),
    ]);
    expect(said('info', 'harness.run.end')).toStrictEqual([
      expect.objectContaining({ stopReason: 'rejected_submits', submits: 3, rejectedSubmits: 3 }),
    ]);
    expect(said('warn', 'harness.run.error')).toStrictEqual([]);
  });

  it('does not stop one refusal before the ceiling', async () => {
    const { logger, said } = logged();
    const { sdk, interrupts } = scriptedSdk([submitting('refused', 'refused')]);
    const result = await runner(sdk, logger).run({ ...params, maxRejectedSubmits: 3 });

    expect(result.stopReason).toBe('end_turn');
    expect(interrupts()).toBe(0);
    expect(submitCalls(result)).toHaveLength(2);
    expect(said('warn', 'harness.run.cap_reached')).toStrictEqual([]);
  });

  it('counts refusals in a row, as the ACP runner does: an accepted submit resets the streak', async () => {
    const { logger } = logged();
    const { sdk, interrupts } = scriptedSdk([
      submitting('refused', 'refused', 'accepted', 'refused', 'refused'),
    ]);
    const result = await runner(sdk, logger).run({ ...params, maxRejectedSubmits: 3 });

    expect(result.stopReason).toBe('end_turn');
    expect(interrupts()).toBe(0);
    expect(submitCalls(result)).toHaveLength(5);
  });

  it('unset means no ceiling: every refusal runs, the run ends as before', async () => {
    const { logger, said } = logged();
    const { sdk, interrupts } = scriptedSdk([
      submitting('refused', 'refused', 'refused', 'refused', 'refused'),
    ]);
    const result = await runner(sdk, logger).run(params);

    expect(result.stopReason).toBe('end_turn');
    expect(interrupts()).toBe(0);
    expect(submitCalls(result).filter((call) => call.isError === true)).toHaveLength(5);
    expect(said('warn', 'harness.run.cap_reached')).toStrictEqual([]);
  });

  it('a run that never names its submit tool is never capped by this', async () => {
    const { logger } = logged();
    const { sdk, interrupts } = scriptedSdk([submitting('refused', 'refused', 'refused')]);
    const result = await runner(sdk, logger).run({ ...base, maxRejectedSubmits: 1 });

    expect(result.stopReason).toBe('end_turn');
    expect(interrupts()).toBe(0);
  });

  it('a one-prompt run (no follow-ups) is stopped the same way', async () => {
    const { logger } = logged();
    const { sdk, interrupts, prompts } = scriptedSdk([
      submitting('refused', 'refused', 'refused', 'refused'),
    ]);
    const result = await runner(sdk, logger).run({ ...params, maxRejectedSubmits: 2 });

    expect(typeof prompts[0]).toBe('string');
    expect(result.stopReason).toBe('rejected_submits');
    expect(interrupts()).toBe(1);
    expect(submitCalls(result)).toHaveLength(2);
  });

  it('what the stream throws while the stopped turn winds down is said, not a harness failure', async () => {
    const { logger, said } = logged();
    const { sdk } = scriptedSdk([submitting('refused', 'refused', 'refused')], 'throw');
    const result = await runner(sdk, logger).run({ ...params, maxRejectedSubmits: 2 });

    expect(result.stopReason).toBe('rejected_submits');
    expect(said('warn', 'claude.headless.capped_stream_error')).toHaveLength(1);
    expect(said('warn', 'harness.run.error')).toStrictEqual([]);
  });
});

// The step fails through the engine's ceiling path the way an ACP run's does: the host hands the
// engine `rejected_submits` with the refusals as its evidence.
describe('through the headless host', () => {
  it('a Claude run stopped at the ceiling submits nothing, for rejected_submits, with its refusals', async () => {
    const { logger } = logged();
    const { sdk } = scriptedSdk([submitting('refused', 'refused', 'refused', 'refused')]);
    const input = {
      spec: {
        contract: { serverName: 'solution_design', submitTool: SUBMIT_TOOL },
        activityRole: 'architect',
      },
      context: {
        activityType: 'solution_architect',
        stepParameters: { assuranceLevel: 2 },
        priorOutputs: {},
      },
      gateContext: {},
      outputSchema: '## Output schema',
      session: {
        sessionTools: { serverName: 'solution_design', tools: [] },
        tools: [],
        allowedTools: [],
        disallowedTools: [],
        // Nothing was ever accepted.
        state: { submitted: vi.fn(), rejections: () => [] },
      },
    } as unknown as ObtainInput;
    const host = createHeadlessHost(runner(sdk, logger), base, undefined, undefined, {
      maxRejectedSubmits: 3,
      maxFollowUps: 3,
    });

    const submission = await host.obtainSubmission(input);

    expect(submission).toMatchObject({
      payload: undefined,
      reason: 'rejected_submits',
      submits: { attempts: 3, rejected: 3, lastRejection: REFUSAL },
    });
    expect(host.lastRun().stopReason).toBe('rejected_submits');
  });
});
