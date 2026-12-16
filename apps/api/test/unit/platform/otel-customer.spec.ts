// I3 (soft multi-tenant) — a span started inside runWithCustomer is tagged with
// customer.id / tenant.client.id by the CustomerBaggageSpanProcessor, and an
// untagged span (outside the context) is not.

import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CustomerBaggageSpanProcessor,
  runWithCustomer,
} from '../../../src/platform/infrastructure/otel/customerContext.js';

const exporter = new InMemorySpanExporter();
let provider: NodeTracerProvider;

beforeAll(() => {
  provider = new NodeTracerProvider({
    // Customer processor first (tags at start), then the in-memory exporter.
    spanProcessors: [new CustomerBaggageSpanProcessor(), new SimpleSpanProcessor(exporter)],
  });
  provider.register();
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  context.disable();
});

describe('CustomerBaggageSpanProcessor', () => {
  it('tags spans created inside runWithCustomer, leaves others untagged', () => {
    exporter.reset();
    const tracer = trace.getTracer('test');

    runWithCustomer('cust-1', 'client-1', () => {
      tracer.startSpan('inside').end();
    });
    tracer.startSpan('outside').end();

    const spans = exporter.getFinishedSpans();
    const inside = spans.find((s) => s.name === 'inside');
    const outside = spans.find((s) => s.name === 'outside');

    expect(inside?.attributes['customer.id']).toBe('cust-1');
    expect(inside?.attributes['tenant.client.id']).toBe('client-1');
    expect(outside?.attributes['customer.id']).toBeUndefined();
  });
});
