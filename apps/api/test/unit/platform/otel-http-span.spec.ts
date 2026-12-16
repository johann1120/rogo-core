// I1 — the inbound HTTP span carries the request's correlationId and is named by its route
// (`otelHttpMiddleware`, src/platform/infrastructure/otel/httpSpan.ts). In production the span is
// @opentelemetry/instrumentation-http's auto server span; here a stand-in middleware opens a SERVER
// span and makes it active, so the spans land in an in-memory exporter instead of Tempo
// (the e2e otel-trace spec read them back from Tempo by TraceQL).
//
// `otelEnabled` is a module-level const read off env at import (`src/tracing.ts`), so the module is
// mocked with a switch the cases flip. That makes this an `isolated` spec.

import { context, SpanKind, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { correlationIdMiddleware } from '../../../src/platform/features/middleware/correlationId.js';
import { otelHttpMiddleware } from '../../../src/platform/infrastructure/otel/httpSpan.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const tracing = vi.hoisted(() => ({ on: true }));
vi.mock('../../../src/tracing.js', () => ({
  get otelEnabled() {
    return tracing.on;
  },
}));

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
  tracing.on = true;
});

afterEach(() => {
  closeLoopbackServers();
});

// The auto server span's stand-in: opened per request, named by the method alone (as the http
// instrumentation names it), active for the rest of the chain, ended when the response finishes.
const serverSpan: RequestHandler = (req, res, next) => {
  const span = trace.getTracer('test-http').startSpan(req.method, { kind: SpanKind.SERVER });
  res.on('finish', () => {
    span.end();
  });
  context.with(trace.setSpan(context.active(), span), next);
};

// The order server.ts mounts them in: correlationId first, then the span's annotation.
function app() {
  const a = express();
  a.use(serverSpan);
  a.use(correlationIdMiddleware);
  a.use(otelHttpMiddleware);
  a.get('/api/clients', (_req, res) => {
    res.json({ data: [] });
  });
  return a;
}

function get(path: string, correlationId?: string) {
  const req = request(onLoopback(app())).get(path);
  return correlationId === undefined ? req : req.set('x-correlation-id', correlationId);
}

describe('otelHttpMiddleware — the inbound span', () => {
  it('carries the correlationId the request sent, and is named by the route', async () => {
    const res = await get('/api/clients', 'corr_unit_otel_1');
    expect(res.status).toBe(200);
    expect(res.headers['x-correlation-id']).toBe('corr_unit_otel_1');

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.kind).toBe(SpanKind.SERVER);
    expect(spans[0]?.name).toBe('GET /api/clients');
    expect(spans[0]?.attributes['correlationId']).toBe('corr_unit_otel_1');
  });

  it('carries the id the server minted when the request sent none — the one echoed back', async () => {
    const res = await get('/api/clients');
    const echoed = String(res.headers['x-correlation-id']);
    expect(echoed).toMatch(/^corr_/);
    expect(exporter.getFinishedSpans()[0]?.attributes['correlationId']).toBe(echoed);
  });

  it('with tracing off, passes straight through and leaves the span as it was', async () => {
    tracing.on = false;
    const res = await get('/api/clients', 'corr_unit_otel_off');
    expect(res.status).toBe(200);
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe('GET');
    expect(spans[0]?.attributes['correlationId']).toBeUndefined();
  });
});
