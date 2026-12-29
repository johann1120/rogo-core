import { context, trace } from '@opentelemetry/api';
import {
  AlwaysOnSampler,
  InMemorySpanExporter,
  ParentBasedSampler,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { correlationStore } from '../../../src/logger.js';
import { TraceNoiseSampler } from '../../../src/platform/infrastructure/otel/TraceNoiseSampler.js';

const QUERY = ['prisma:client:operation', 'prisma:client:serialize', 'prisma:client:db_query'];

describe('TraceNoiseSampler', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({
    sampler: new TraceNoiseSampler(
      new ParentBasedSampler({ root: new AlwaysOnSampler() }),
      () => correlationStore.getStore()?.sweep !== undefined,
    ),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  const tracer = provider.getTracer('test');

  function work(root: string, children: readonly string[]): string[] {
    tracer.startActiveSpan(root, (span) => {
      for (const child of children) tracer.startSpan(child).end();
      span.end();
    });
    return exporter.getFinishedSpans().map(({ name }) => name);
  }

  beforeEach(() => {
    provider.register();
  });
  afterEach(() => {
    exporter.reset();
    context.disable();
    trace.disable();
  });

  it('keeps a request’s queries and drops their bookkeeping', () => {
    expect(
      work('GET', [
        ...QUERY,
        'prisma:client:start_transaction',
        'prisma:client:commit_transaction',
        'prisma:client:transaction',
      ]),
    ).toEqual([
      'prisma:client:operation',
      'prisma:client:db_query',
      'prisma:client:transaction',
      'GET',
    ]);
  });

  it('keeps a sweep and its other work, and drops its queries', () => {
    const names = correlationStore.run(
      { correlationId: 'sweep:x', requestId: 'sweep:x', sweep: 'x' },
      () => work('sweep.x', [...QUERY, 'git.operation']),
    );
    expect(names).toEqual(['git.operation', 'sweep.x']);
  });

  it('drops what runs under a dropped span', () => {
    tracer.startActiveSpan('prisma:client:commit_transaction', (span) => {
      tracer.startSpan('prisma:client:db_query').end();
      span.end();
    });
    expect(exporter.getFinishedSpans()).toEqual([]);
  });
});
