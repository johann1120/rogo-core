// Shared accessor for the Rogo tracer. Returns the global API tracer, which is a
// no-op when tracing.ts did not register a provider (OTEL_ENABLED off) — so
// every span seam in the codebase compiles and runs unchanged whether or not
// the spine is on.

import { type Attributes, SpanKind, SpanStatusCode, type Tracer, trace } from '@opentelemetry/api';

export const TRACER_NAME = 'rogo-api';

export function getTracer(): Tracer {
  return trace.getTracer(TRACER_NAME);
}

/**
 * Wrap an async call in a CLIENT span (for explicit outbound-call
 * instrumentation, e.g. GitHub). Records the exception + sets ERROR status on
 * throw, always ends the span. A transparent no-op when tracing is off.
 */
export function withClientSpan<T>(
  name: string,
  attributes: Attributes,
  fn: () => Promise<T>,
): Promise<T> {
  return getTracer().startActiveSpan(name, { kind: SpanKind.CLIENT, attributes }, async (span) => {
    try {
      return await fn();
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.recordException(error as Error);
      throw error;
    } finally {
      span.end();
    }
  });
}
