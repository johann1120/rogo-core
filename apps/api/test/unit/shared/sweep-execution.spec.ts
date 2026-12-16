import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { processRuntimeOperations } from '../../../src/platform/core/runtime-diagnostics/operations.js';
import {
  currentRunIds,
  noteSweepFailure,
  withRunContext,
  withSweep,
} from '../../../src/run-context.js';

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
beforeEach(() => {
  exporter.reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('sweep execution observation', () => {
  it('creates independent roots under a request and parents stage spans beneath each pass', async () => {
    const tracer = trace.getTracer('sweep-test');
    await tracer.startActiveSpan('request', async (request) => {
      await withRunContext(
        { correlationId: 'request-correlation', changeRequestId: 'private-cr' },
        () =>
          Promise.all(
            ['one', 'two'].map((name) =>
              withSweep(name, async () => {
                await Promise.resolve();
                expect(currentRunIds().correlationId).toBe(`sweep:${name}`);
                expect(currentRunIds().changeRequestId).toBeUndefined();
                tracer.startSpan(`stage.${name}`).end();
              }),
            ),
          ),
      );
      request.end();
    });
    const spans = exporter.getFinishedSpans();
    for (const name of ['one', 'two']) {
      const root = spans.find((span) => span.name === `sweep.${name}`);
      const child = spans.find((span) => span.name === `stage.${name}`);
      expect(root?.parentSpanId).toBeUndefined();
      expect(child?.parentSpanId).toBe(root?.spanContext().spanId);
      expect(root?.attributes['rogo.sweep.run_id']).toEqual(expect.any(String));
    }
    const records = processRuntimeOperations
      .read()
      .filter((o) => o.kind === 'sweep' && ['one', 'two'].includes(o.operation));
    expect(records).toHaveLength(2);
    expect(new Set(records.map((o) => o.id)).size).toBe(2);
  });

  it('emits one failed terminal outcome even when a domain callback catches its error', async () => {
    await withSweep('caught_failure', async () => {
      try {
        await Promise.reject(new Error('domain failure'));
      } catch {
        noteSweepFailure();
      }
    });
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.status.code).toBe(SpanStatusCode.ERROR);
    const records = processRuntimeOperations.read().filter((o) => o.operation === 'caught_failure');
    expect(records).toHaveLength(1);
    expect(records[0]?.state).toBe('failed');
  });
  it('keeps callback results and span closure when operation telemetry is unavailable', async () => {
    vi.spyOn(processRuntimeOperations, 'begin').mockImplementation(() => {
      throw new Error('sink unavailable');
    });
    expect(await withSweep('unobserved', () => 42)).toBe(42);
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(exporter.getFinishedSpans()[0]?.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it('aggregates child processes by exact pass identity, excluding concurrent same-name work', async () => {
    await withSweep('aggregate', () => {
      const id = currentRunIds().sweepRunId;
      if (id === undefined) throw new Error('missing sweep identity');
      const observation = {
        id: 'git-child',
        kind: 'git' as const,
        operation: 'blob-read',
        state: 'completed' as const,
        queuedMs: 2,
        runMs: 4,
        processes: 1,
        spawnMs: 0.5,
        correlationId: 'sweep:aggregate',
      };
      processRuntimeOperations.record({ ...observation, sweepRunId: id });
      processRuntimeOperations.record({
        ...observation,
        id: 'other-child',
        sweepRunId: 'another-pass',
        processes: 99,
      });
      expect(processRuntimeOperations.summarizeSweep(id)).toMatchObject({
        processes: 1,
        operations: 1,
        spawnMs: 0.5,
        queuedMs: 2,
        runMs: 4,
      });
    });
  });
});
