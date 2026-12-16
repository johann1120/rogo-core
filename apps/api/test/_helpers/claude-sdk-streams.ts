// SDK message streams in the shape `@anthropic-ai/claude-agent-sdk` 0.3.281
// emits them, for running the real `ClaudeAgentSdkRunner` over a stub SDK
// module (subscription-fallback D14 baseline (c), and the error-class map of
// Phase 3). Plain records, not `SdkMessage`: the narrow consumption shape
// leaves out fields the runner does not read yet (`error` on an assistant
// message, `rate_limit_info`), and a recorded stream carries them anyway.

import type {
  SdkMessage,
  SdkModule,
} from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';

export type RecordedSdkStream = readonly Record<string, unknown>[];

const INIT = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' };

function assistant(text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: {
      content: [{ type: 'text', text }],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
    ...extra,
  };
}

function result(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'result',
    session_id: 'sdk-1',
    num_turns: 1,
    duration_ms: 1200,
    total_cost_usd: 0.01,
    usage: { input_tokens: 100, output_tokens: 20 },
    ...fields,
  };
}

// A rate-limit event as a subscription run receives it (`SDKRateLimitEvent`).
export function rateLimitEvent(info: Record<string, unknown>): Record<string, unknown> {
  return { type: 'rate_limit_event', session_id: 'sdk-1', uuid: 'rl-1', rate_limit_info: info };
}

// One second-precision epoch, as the SDK reports `resetsAt`.
export const RESETS_AT = 1_791_013_200;
export const SEVEN_DAY_RESETS_AT = 1_791_122_400;
export const OVERAGE_RESETS_AT = 1_793_491_200;

// The windows the CLI sends with every event (`unifiedWindows`, CLI 2.1.281):
// a 0–1 fraction used and an epoch-second reset each. Not in the SDK's
// typings; the spike recorded it on every live event.
export function unifiedWindows(
  fiveHour: number,
  sevenDay: number,
): Record<string, { utilization: number; resetsAt: number }> {
  return {
    five_hour: { utilization: fiveHour, resetsAt: RESETS_AT },
    seven_day: { utilization: sevenDay, resetsAt: SEVEN_DAY_RESETS_AT },
  };
}

export const CLAUDE_STREAMS: Readonly<Record<string, RecordedSdkStream>> = {
  // Live, 2026-10-03 (`rogo-local-api-1`, two runs, identical): one event per
  // run, after init. `overageStatus: 'allowed'` is extra usage switched on and
  // unused.
  success: [
    INIT,
    rateLimitEvent({
      status: 'allowed',
      resetsAt: RESETS_AT,
      rateLimitType: 'five_hour',
      overageStatus: 'allowed',
      overageResetsAt: OVERAGE_RESETS_AT,
      isUsingOverage: false,
      unifiedWindows: unifiedWindows(0.12, 0.71),
    }),
    assistant('done'),
    result({ subtype: 'success', is_error: false, result: 'done', stop_reason: 'end_turn' }),
  ],
  max_turns: [
    INIT,
    assistant('still working'),
    result({ subtype: 'error_max_turns', is_error: true, errors: [] }),
  ],
  budget: [
    INIT,
    assistant('still working'),
    result({ subtype: 'error_max_budget_usd', is_error: true, errors: [] }),
  ],
  error_during_execution: [
    INIT,
    result({ subtype: 'error_during_execution', is_error: true, errors: ['boom'] }),
  ],
  // The plan's window used up: the CLI rejects the request, says so in an
  // assistant message flagged `rate_limit`, and ends on an error result.
  usage_limit: [
    INIT,
    rateLimitEvent({
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: RESETS_AT,
      overageStatus: 'rejected',
      isUsingOverage: false,
      unifiedWindows: unifiedWindows(1, 0.8),
    }),
    assistant("You've hit your limit · resets 3pm", { error: 'rate_limit' }),
    result({
      subtype: 'success',
      is_error: true,
      result: "You've hit your limit · resets 3pm",
      total_cost_usd: 0,
    }),
  ],
  // Extra usage switched on: the plan's window is over and the run goes on,
  // billed (Q12). The CLI sets `isUsingOverage` only beside `rejected`.
  overage: [
    INIT,
    rateLimitEvent({
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: RESETS_AT,
      overageStatus: 'allowed',
      overageResetsAt: OVERAGE_RESETS_AT,
      isUsingOverage: true,
      unifiedWindows: unifiedWindows(1, 0.8),
    }),
    assistant('done'),
    result({ subtype: 'success', is_error: false, result: 'done', stop_reason: 'end_turn' }),
  ],
  auth: [
    INIT,
    assistant('Invalid API key · Please run /login', { error: 'authentication_failed' }),
    result({
      subtype: 'success',
      is_error: true,
      result: 'Invalid API key · Please run /login',
      total_cost_usd: 0,
    }),
  ],
  overloaded: [
    INIT,
    assistant('API Error: 529 Overloaded', { error: 'overloaded' }),
    result({
      subtype: 'success',
      is_error: true,
      result: 'API Error: 529 Overloaded',
      total_cost_usd: 0,
    }),
  ],
  server_error: [
    INIT,
    assistant('API Error: 500 Internal server error', { error: 'server_error' }),
    result({
      subtype: 'success',
      is_error: true,
      result: 'API Error: 500 Internal server error',
      total_cost_usd: 0,
    }),
  ],
  invalid_request: [
    INIT,
    assistant('API Error: 400 prompt is too long', { error: 'invalid_request' }),
    result({
      subtype: 'success',
      is_error: true,
      result: 'API Error: 400 prompt is too long',
      total_cost_usd: 0,
    }),
  ],
};

// The stream dies under the runner: the CLI process exits before a result.
export const CLAUDE_PROCESS_EXIT = 'Claude Code process exited with code 1';

// A stub SDK module whose `query()` replays `stream`, then throws `thenThrow`
// when given. `seen` receives the options the runner passed.
export function stubSdk(
  stream: RecordedSdkStream,
  seen?: (options: Record<string, unknown>) => void,
  thenThrow?: string,
): SdkModule {
  return {
    query: ({ options }) => {
      seen?.(options);
      return {
        // eslint-disable-next-line @typescript-eslint/require-await -- an async generator is the SDK's shape
        async *[Symbol.asyncIterator](): AsyncGenerator<SdkMessage> {
          for (const message of stream) yield message as unknown as SdkMessage;
          if (thenThrow !== undefined) throw new Error(thenThrow);
        },
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
}
