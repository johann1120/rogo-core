// I1 — with a tracer provider registered, the GenAI span builders must emit the
// standards-based `gen_ai.*` span tree (invoke_agent → chat per turn →
// execute_tool per tool call) carrying model + token usage + finish reason, and
// injectTraceContextIntoEnv must hand a W3C TRACEPARENT to the subprocess env.
//
// We register an in-memory provider directly (not via tracing.ts, which is
// env-gated) so the global `trace.getTracer()` the helpers call resolves to it.

import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import {
  finishInvokeAgentSpan,
  injectTraceContextIntoEnv,
  recordAgentTurns,
  recordInteractiveTurn,
  startInteractiveAgentSpan,
  withInvokeAgentSpan,
} from '../../../src/platform/infrastructure/otel/genai.js';

const exporter = new InMemorySpanExporter();
let provider: NodeTracerProvider;

beforeAll(() => {
  provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  provider.register();
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  context.disable();
});

const TURNS: CapturedTurn[] = [
  {
    index: 1,
    text: 'thinking',
    textBytes: 8,
    toolCalls: [
      { toolUseId: 'a', name: 'Read', input: { file: 'x' } },
      { toolUseId: 'b', name: 'Bash', input: { cmd: 'ls' }, isError: true },
    ],
    usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    startedAt: '2026-06-30T10:00:00.000Z',
    endedAt: '2026-06-30T10:00:01.000Z',
  },
];

describe('GenAI spans — provider registered', () => {
  it('emits invoke_agent → chat → execute_tool with gen_ai.* attributes', async () => {
    exporter.reset();

    await withInvokeAgentSpan({ model: 'sonnet', correlationId: 'corr_test' }, (span) => {
      recordAgentTurns(TURNS, 'sonnet');
      finishInvokeAgentSpan(span, {
        model: 'sonnet',
        usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 },
        stopReason: 'end_turn',
      });
      return Promise.resolve();
    });

    const spans = exporter.getFinishedSpans();
    const byName = (n: string) => spans.filter((s) => s.name.startsWith(n));

    const agent = byName('invoke_agent');
    expect(agent).toHaveLength(1);
    expect(agent[0]?.attributes['gen_ai.operation.name']).toBe('invoke_agent');
    expect(agent[0]?.attributes['gen_ai.request.model']).toBe('sonnet');
    expect(agent[0]?.attributes['correlationId']).toBe('corr_test');
    expect(agent[0]?.attributes['gen_ai.usage.input_tokens']).toBe(11);
    expect(agent[0]?.attributes['gen_ai.response.finish_reasons']).toEqual(['end_turn']);

    const chat = byName('chat');
    expect(chat).toHaveLength(1);
    expect(chat[0]?.attributes['gen_ai.usage.output_tokens']).toBe(20);
    // chat nests under invoke_agent.
    expect(chat[0]?.parentSpanId).toBe(agent[0]?.spanContext().spanId);

    const tools = byName('execute_tool');
    expect(
      tools
        .map((s) => s.attributes['gen_ai.tool.name'] as string)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['Bash', 'Read']);
    // execute_tool nests under its chat turn.
    expect(tools[0]?.parentSpanId).toBe(chat[0]?.spanContext().spanId);
    const bash = tools.find((s) => s.attributes['gen_ai.tool.name'] === 'Bash');
    expect(bash?.attributes['gen_ai.tool.is_error']).toBe(true);
  });

  it('emits an interactive invoke_agent span with chat turns + execute_tool children', () => {
    exporter.reset();
    const span = startInteractiveAgentSpan({ model: 'sonnet', correlationId: 'corr_i' });
    recordInteractiveTurn(span, 'sonnet', { inputTokens: 12, outputTokens: 7 }, ['Read', 'Bash']);
    span.end();

    const spans = exporter.getFinishedSpans();
    const agent = spans.filter((s) => s.name.startsWith('invoke_agent'));
    expect(agent).toHaveLength(1);
    expect(agent[0]?.attributes['gen_ai.agent.mode']).toBe('interactive');

    const chat = spans.filter((s) => s.name.startsWith('chat'));
    expect(chat).toHaveLength(1);
    expect(chat[0]?.attributes['gen_ai.usage.input_tokens']).toBe(12);
    expect(chat[0]?.parentSpanId).toBe(agent[0]?.spanContext().spanId);

    const tools = spans.filter((s) => s.name.startsWith('execute_tool'));
    expect(
      tools
        .map((s) => s.attributes['gen_ai.tool.name'])
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(['Bash', 'Read']);
    // tool spans nest under the chat turn span.
    expect(tools[0]?.parentSpanId).toBe(chat[0]?.spanContext().spanId);
  });

  it('injects a W3C TRACEPARENT into the subprocess env under an active span', async () => {
    const captured: Record<string, string | undefined> = {};
    await withInvokeAgentSpan({ model: 'sonnet' }, () => {
      injectTraceContextIntoEnv(captured);
      return Promise.resolve();
    });
    expect(captured['TRACEPARENT']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
  });
});
