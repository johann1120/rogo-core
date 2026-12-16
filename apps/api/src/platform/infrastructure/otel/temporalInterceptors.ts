// I1 — assembles the official Temporal OpenTelemetry interceptors (client +
// worker activity + workflow) so a single trace follows a CR across the
// client → workflow → activity → agent boundary that a flat correlationId
// can't cross. Temporal propagates W3C `traceparent` through workflow/activity
// headers; the workflow-side interceptor exports spans via a SINK (not new
// commands), which is why it is replay-safe and does not violate the workflow
// replay guard. The H4 replay-determinism gate (run in the e2e suite with
// OTEL_ENABLED on) is the proof.
//
// Everything here is GATED on otelEnabled: when off, the helpers return
// undefined and the client/worker are constructed exactly as before — the
// worker bundle is byte-identical, so nothing perturbs replay.

import { createRequire } from 'node:module';
import type { ClientInterceptors } from '@temporalio/client';
// Root import is Node-safe: the package is CJS and its workflow `runtime`
// module guards its global-patching behind an `inWorkflowContext()` check, so
// nothing workflow-sandbox-only executes when imported in the worker process.
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
  OpenTelemetryActivityOutboundInterceptor,
  type OpenTelemetrySinks,
  OpenTelemetryWorkflowClientInterceptor,
} from '@temporalio/interceptors-opentelemetry';
import type { InjectedSinks, WorkerInterceptors } from '@temporalio/worker';

import { getOtelResource, getOtelSpanProcessor, otelEnabled } from '../../../tracing.js';

/** Client-side interceptors for the workflow Client (wraps start/signal/query,
 *  injecting trace context into workflow headers). Undefined when OTel is off. */
export function otelClientInterceptors(): ClientInterceptors | undefined {
  if (!otelEnabled) return undefined;
  return { workflow: [new OpenTelemetryWorkflowClientInterceptor()] };
}

/** Worker interceptors: per-activity inbound/outbound (span around each activity,
 *  linked to its parent via the activity input headers) + the bundled
 *  workflow-side interceptor module. Undefined when OTel is off. */
export function otelWorkerInterceptors(): WorkerInterceptors | undefined {
  if (!otelEnabled) return undefined;
  const require = createRequire(import.meta.url);
  return {
    activity: [
      (ctx) => ({
        inbound: new OpenTelemetryActivityInboundInterceptor(ctx),
        outbound: new OpenTelemetryActivityOutboundInterceptor(ctx),
      }),
    ],
    workflowModules: [
      require.resolve('@temporalio/interceptors-opentelemetry/lib/workflow-interceptors'),
    ],
  };
}

/** Worker sinks: the workflow-side span exporter the workflow interceptor pushes
 *  spans into, reusing the same BatchSpanProcessor + Resource as the rest of the
 *  process. Undefined when OTel is off (or, defensively, if the processor/
 *  resource weren't built). */
export function otelWorkerSinks(): InjectedSinks<OpenTelemetrySinks> | undefined {
  if (!otelEnabled) return undefined;
  const processor = getOtelSpanProcessor();
  const resource = getOtelResource();
  if (!processor || !resource) return undefined;
  return { exporter: makeWorkflowExporter(processor, resource) };
}
