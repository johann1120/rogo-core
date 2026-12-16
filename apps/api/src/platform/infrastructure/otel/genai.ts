// I1 — OpenTelemetry GenAI-semantic-convention spans for the agent runner, plus
// W3C trace-context injection into the agent subprocess env.
//
// We emit the standards-based `gen_ai.*` spans (invoke_agent → chat per turn →
// execute_tool per tool call) so any LLM-observability tool that speaks the
// convention works against Rogo out of the box — portability is the point, not
// the specific backend. Spans are reconstructed from the per-turn data G1
// already captures (CapturedTurn carries usage + tool calls + timestamps), so
// the pure message-fold stays pure: instrumentation lives on the real run path
// only, never in foldSdkMessages.

import { type Attributes, context, propagation, type Span, trace } from '@opentelemetry/api';

import type { CapturedTurn } from '../../../agent-execution/core/domain/agent.js';
import type { RunResult } from '../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';

import { getTracer } from './tracer.js';

// gen_ai.* attribute keys (literal strings — the convention is stable and
// portable regardless of which @opentelemetry/semantic-conventions ships them).
const GEN_AI = {
  operationName: 'gen_ai.operation.name',
  system: 'gen_ai.system',
  requestModel: 'gen_ai.request.model',
  responseModel: 'gen_ai.response.model',
  finishReasons: 'gen_ai.response.finish_reasons',
  inputTokens: 'gen_ai.usage.input_tokens',
  outputTokens: 'gen_ai.usage.output_tokens',
  toolName: 'gen_ai.tool.name',
} as const;

const SYSTEM_ANTHROPIC = 'anthropic';

export interface InvokeAgentAttrs {
  model: string;
  agentName?: string;
  correlationId?: string;
}

/**
 * Run `fn` inside an `invoke_agent` span (the per-phase agent invocation). The
 * span is active for the body, so the per-turn `chat`/`execute_tool` spans and
 * any downstream spans nest under it. Transparent (callback result passes
 * through) and a no-op when tracing is off.
 */
export async function withInvokeAgentSpan<T>(
  attrs: InvokeAgentAttrs,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const spanAttrs: Attributes = {
    [GEN_AI.operationName]: 'invoke_agent',
    [GEN_AI.system]: SYSTEM_ANTHROPIC,
    [GEN_AI.requestModel]: attrs.model,
  };
  if (attrs.agentName !== undefined) spanAttrs['gen_ai.agent.name'] = attrs.agentName;
  if (attrs.correlationId !== undefined) spanAttrs['correlationId'] = attrs.correlationId;

  return getTracer().startActiveSpan(
    attrs.agentName ? `invoke_agent ${attrs.agentName}` : 'invoke_agent',
    { attributes: spanAttrs },
    async (span) => {
      try {
        return await fn(span);
      } finally {
        span.end();
      }
    },
  );
}

function toMs(iso: string): number | undefined {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

/**
 * Emit one `chat` span per captured turn (carrying token usage), and one
 * `execute_tool` span per tool call nested under its turn — reconstructed from
 * the captured timestamps so the tree reflects real ordering. Parents under the
 * currently-active span (the invoke_agent span). No-op when tracing is off
 * (the no-op tracer's spans are free) and safe to call after the stream ends.
 */
export function recordAgentTurns(turns: readonly CapturedTurn[], model: string): void {
  const tracer = getTracer();
  for (const turn of turns) {
    const startTime = toMs(turn.startedAt);
    const endTime = toMs(turn.endedAt);
    const chatAttrs: Attributes = {
      [GEN_AI.operationName]: 'chat',
      [GEN_AI.system]: SYSTEM_ANTHROPIC,
      [GEN_AI.requestModel]: model,
      'gen_ai.turn.index': turn.index,
    };
    if (turn.usage) {
      chatAttrs[GEN_AI.inputTokens] = turn.usage.inputTokens;
      chatAttrs[GEN_AI.outputTokens] = turn.usage.outputTokens;
    }
    const chatSpan = tracer.startSpan(
      `chat ${model}`,
      startTime === undefined ? { attributes: chatAttrs } : { attributes: chatAttrs, startTime },
    );
    // Tool spans nest under the turn's chat span.
    context.with(trace.setSpan(context.active(), chatSpan), () => {
      for (const call of turn.toolCalls) {
        const toolAttrs: Attributes = {
          [GEN_AI.operationName]: 'execute_tool',
          [GEN_AI.toolName]: call.name,
        };
        if (call.isError !== undefined) toolAttrs['gen_ai.tool.is_error'] = call.isError;
        const toolSpan = tracer.startSpan(
          `execute_tool ${call.name}`,
          startTime === undefined
            ? { attributes: toolAttrs }
            : { attributes: toolAttrs, startTime },
        );
        toolSpan.end(endTime);
      }
    });
    chatSpan.end(endTime);
  }
}

/**
 * Start a long-lived `invoke_agent` span for an interactive session (the socket
 * path, where there is no single sync scope to wrap). Returns the span; the
 * caller ends it when the session closes. No-op span when tracing is off.
 */
export function startInteractiveAgentSpan(attrs: InvokeAgentAttrs): Span {
  const spanAttrs: Attributes = {
    [GEN_AI.operationName]: 'invoke_agent',
    [GEN_AI.system]: SYSTEM_ANTHROPIC,
    [GEN_AI.requestModel]: attrs.model,
    'gen_ai.agent.mode': 'interactive',
  };
  if (attrs.correlationId !== undefined) spanAttrs['correlationId'] = attrs.correlationId;
  return getTracer().startSpan('invoke_agent interactive', { attributes: spanAttrs });
}

/** Record one `execute_tool` span as a child of the given session span. */
export function recordToolUnder(parent: Span, toolName: string): void {
  const span = getTracer().startSpan(
    `execute_tool ${toolName}`,
    { attributes: { [GEN_AI.operationName]: 'execute_tool', [GEN_AI.toolName]: toolName } },
    trace.setSpan(context.active(), parent),
  );
  span.end();
}

/**
 * Record one interactive `chat` turn under the session span (carrying token
 * usage), with its `execute_tool` children nested beneath it — matching the
 * batch runner's invoke_agent → chat → execute_tool shape.
 */
export function recordInteractiveTurn(
  parent: Span,
  model: string,
  usage: { inputTokens: number; outputTokens: number } | undefined,
  toolNames: readonly string[],
): void {
  const tracer = getTracer();
  const attrs: Attributes = {
    [GEN_AI.operationName]: 'chat',
    [GEN_AI.system]: SYSTEM_ANTHROPIC,
    [GEN_AI.requestModel]: model,
  };
  if (usage) {
    attrs[GEN_AI.inputTokens] = usage.inputTokens;
    attrs[GEN_AI.outputTokens] = usage.outputTokens;
  }
  const chatSpan = tracer.startSpan(
    `chat ${model}`,
    { attributes: attrs },
    trace.setSpan(context.active(), parent),
  );
  for (const name of toolNames) recordToolUnder(chatSpan, name);
  chatSpan.end();
}

/** Stamp the result's aggregate usage + finish reason onto the invoke_agent span. */
export function finishInvokeAgentSpan(
  span: Span,
  result: Pick<RunResult, 'usage' | 'stopReason' | 'model'>,
): void {
  span.setAttribute(GEN_AI.responseModel, result.model);
  span.setAttribute(GEN_AI.inputTokens, result.usage.inputTokens);
  span.setAttribute(GEN_AI.outputTokens, result.usage.outputTokens);
  span.setAttribute(GEN_AI.finishReasons, [result.stopReason]);
}

/**
 * Inject the current W3C trace context into a subprocess env map as the
 * conventional UPPERCASE `TRACEPARENT`/`TRACESTATE` vars, so the Claude
 * subprocess (and anything it spawns that speaks OTel) can continue the trace.
 * No-op when there is no active span context. Mutates `target` in place.
 */
export function injectTraceContextIntoEnv(target: Record<string, string | undefined>): void {
  propagation.inject(context.active(), target, {
    set: (carrier, key, value) => {
      (carrier as Record<string, string>)[key.toUpperCase()] = value;
    },
  });
}
