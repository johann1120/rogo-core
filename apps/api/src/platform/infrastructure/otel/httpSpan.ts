// I1 — annotate the inbound HTTP span with the correlationId (the cross-spine
// retrieval key Grafana's Loki↔Tempo derived field links on) + the matched
// route. The span itself is created by @opentelemetry/instrumentation-http (the
// auto server span); we don't create our own — an explicit second span both
// double-counted the request and, when we tried to suppress the auto one,
// no-op'd the whole trace. So this middleware just enriches the active span.
//
// Runs right after correlationIdMiddleware, so the correlationId is in the ALS
// frame. A straight pass-through when tracing is off.

import { trace } from '@opentelemetry/api';
import type { RequestHandler } from 'express';

import { correlationStore } from '../../../logger.js';
import { otelEnabled } from '../../../tracing.js';

export const otelHttpMiddleware: RequestHandler = (req, _res, next) => {
  if (!otelEnabled) {
    next();
    return;
  }

  const span = trace.getActiveSpan();
  if (span) {
    const correlationId = correlationStore.getStore()?.correlationId;
    if (correlationId !== undefined) span.setAttribute('correlationId', correlationId);
    // Name the auto span by the matched route (it defaults to just the method).
    span.updateName(`${req.method} ${req.path}`);
  }

  next();
};
