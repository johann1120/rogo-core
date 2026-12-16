// I1 — with OTEL_ENABLED off (the default `pnpm check` env), the trace spine
// must be completely inert: no provider, undefined interceptors/sinks, and the
// span helpers must pass values through without touching any collector.

import { describe, expect, it } from 'vitest';

import {
  injectTraceContextIntoEnv,
  recordAgentTurns,
  withInvokeAgentSpan,
} from '../../../src/platform/infrastructure/otel/genai.js';
import {
  otelClientInterceptors,
  otelWorkerInterceptors,
  otelWorkerSinks,
} from '../../../src/platform/infrastructure/otel/temporalInterceptors.js';
import {
  getOtelResource,
  getOtelSpanProcessor,
  otelEnabled,
  shutdownTracing,
} from '../../../src/tracing.js';

describe('OTel spine — disabled (OTEL_ENABLED off)', () => {
  it('registers no provider and exposes no resource/processor', async () => {
    expect(otelEnabled).toBe(false);
    expect(getOtelResource()).toBeUndefined();
    expect(getOtelSpanProcessor()).toBeUndefined();
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });

  it('returns no Temporal interceptors or sinks', () => {
    expect(otelClientInterceptors()).toBeUndefined();
    expect(otelWorkerInterceptors()).toBeUndefined();
    expect(otelWorkerSinks()).toBeUndefined();
  });

  it('span helpers are transparent no-ops', async () => {
    const out = await withInvokeAgentSpan({ model: 'sonnet' }, () => Promise.resolve(42));
    expect(out).toBe(42);

    // Does not throw with a real captured-turn shape.
    expect(() => {
      recordAgentTurns(
        [
          {
            index: 1,
            textBytes: 0,
            toolCalls: [{ toolUseId: 't1', name: 'Read', input: {} }],
            usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
          },
        ],
        'sonnet',
      );
    }).not.toThrow();

    // No active span → no traceparent injected.
    const env: Record<string, string | undefined> = {};
    injectTraceContextIntoEnv(env);
    expect(env['TRACEPARENT']).toBeUndefined();
  });
});
