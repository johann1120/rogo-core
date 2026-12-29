// I1 — the OpenTelemetry trace spine. Imported as the FIRST line of index.ts so
// the global TracerProvider + W3C propagator exist before any request-time span
// is created. We use EXPLICIT instrumentation (HTTP-span middleware, the
// official Temporal OTel interceptors, GenAI spans in the agent runner) rather
// than module-patching auto-instrumentation — that sidesteps the import-in-the-
// middle ESM loader-hook setup across our three entrypoints (tsx dev / node prod
// / docker) and yields a cleaner, intentional span tree.
//
// Gated by OTEL_ENABLED (explicit, fail-loud-on-misconfig at env.ts boot). When
// off, NO provider is registered: the @opentelemetry/api global returns a no-op
// tracer, so every span seam in the codebase is inert at zero cost. Tempo
// sizing / prod export + retention is deferred (E3, production-hardening plan).

import { DiagLogLevel, diag } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { Resource } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  type SpanProcessor,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';

import { env } from './env.js';
import { correlationStore, getLogger } from './logger.js';
import { CustomerBaggageSpanProcessor } from './platform/infrastructure/otel/customerContext.js';
import { TraceNoiseSampler } from './platform/infrastructure/otel/TraceNoiseSampler.js';

export const otelEnabled = env.OTEL_ENABLED;

let provider: NodeTracerProvider | undefined;
let resource: Resource | undefined;
let spanProcessor: SpanProcessor | undefined;

if (otelEnabled) {
  // OTEL_EXPORTER_OTLP_ENDPOINT is guaranteed present here (env.ts refuses to
  // boot with OTEL_ENABLED set and no endpoint). It is the OTLP/HTTP base; the
  // traces signal lives at `${base}/v1/traces`. Set explicitly — no env magic.
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (base === undefined) {
    // Unreachable — kept as a loud guard rather than a silent assertion.
    throw new Error('OTEL_ENABLED is set but OTEL_EXPORTER_OTLP_ENDPOINT is undefined.');
  }

  const otlpHost = new URL(base).hostname;

  // OTel's own failures — an export Tempo refused or never answered — on the log at warn, never
  // silent (run-logging 15.5). Before the exporter exists, so its first failure is caught.
  installOtelDiagLogger();

  resource = new Resource({
    'service.name': env.OTEL_SERVICE_NAME,
    'service.version': env.DEPLOY_SHA,
    // I1 — the deploy-SHA tag I4 diffs behaviour across.
    'deploy.sha': env.DEPLOY_SHA,
    'deployment.environment': env.NODE_ENV,
  });

  const exporter = new OTLPTraceExporter({ url: `${base.replace(/\/$/, '')}/v1/traces` });
  spanProcessor = new BatchSpanProcessor(exporter);

  provider = new NodeTracerProvider({
    resource,
    // ParentBased so a sampled parent (HTTP/workflow) keeps its whole subtree;
    // the ratio only decides for roots. 1 in dev keeps everything.
    sampler: new TraceNoiseSampler(
      new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(env.OTEL_SAMPLE_RATIO) }),
      () => correlationStore.getStore()?.sweep !== undefined,
    ),
    // The customer-baggage processor runs first (tags spans at start), then the
    // batch exporter ships them.
    spanProcessors: [new CustomerBaggageSpanProcessor(), spanProcessor],
  });
  // Default registration installs the W3C trace-context + baggage propagator
  // and the AsyncHooks context manager (so spans nest across awaits, sharing
  // the same async substrate as our correlationId ALS frame).
  provider.register();

  // Auto-instrument outbound Redis calls + Prisma DB queries. Both ioredis and
  // @prisma/client are CJS, so require-in-the-middle patches them without an ESM
  // loader hook (tracing.ts is imported before any module that loads them). Each
  // Redis command / SQL query becomes a child span under the active request or
  // agent span, so a slow trace shows WHICH query was slow.
  registerInstrumentations({
    instrumentations: [
      new HttpInstrumentation({
        // NOTE: ignoreIncomingRequestHook implements "ignore" by SUPPRESSING
        // tracing for the whole request — which no-ops every downstream span and
        // kills all traces. So we do NOT ignore incoming; the auto http server
        // span IS the inbound span (otelHttpMiddleware now just annotates it
        // with correlationId + route rather than creating its own).
        // Do NOT trace the app's own span-export POST to Tempo (feedback loop).
        ignoreOutgoingRequestHook: (options) => {
          const host =
            (options as { hostname?: string; host?: string }).hostname ??
            (options as { hostname?: string; host?: string }).host ??
            '';
          return host.includes(otlpHost);
        },
      }),
      // Express middleware auto-spans are intentionally omitted: express is a
      // CJS module imported before the instrumentation's require hook is in
      // place under ESM, so it can't be patched without the import-in-the-middle
      // loader wired into startup. http (a core module) patches fine and covers
      // the valuable part — outbound calls + the inbound server span.
      new IORedisInstrumentation(),
      new PrismaInstrumentation(),
    ],
  });
}

/** The Resource (service.name/version + deploy.sha) — needed by the worker's
 *  workflow span-exporter sink so workflow-side spans carry the same identity.
 *  Undefined when tracing is off. */
export function getOtelResource(): Resource | undefined {
  return resource;
}

/** The shared BatchSpanProcessor — the worker's `makeWorkflowExporter` sink
 *  reuses it so workflow-sandbox spans flush through the same pipeline.
 *  Undefined when tracing is off. */
export function getOtelSpanProcessor(): SpanProcessor | undefined {
  return spanProcessor;
}

/** Flush + shut the provider down on process exit so no batched spans are lost.
 *  A no-op when tracing is off. */
export async function shutdownTracing(): Promise<void> {
  if (provider) await provider.shutdown();
}

// The same message at most once a minute, the rest counted (the contract's "Repeats": Tempo down
// fails every batch). Written in a frame of its own: the batch timer would otherwise carry the
// frame of whichever change request's span first started it.
// A function declaration, not a `const`: it is hoisted, and the module calls
// `installOtelDiagLogger()` near its top.
function quiet(): void {
  // Info, debug and verbose diag lines are not wanted.
}

function installOtelDiagLogger(): void {
  const DIAG_REPEAT_MS = 60_000;
  const last = new Map<string, { at: number; suppressed: number }>();
  const write =
    (diagLevel: 'error' | 'warn') =>
    (message: string, ...args: unknown[]): void => {
      const now = Date.now();
      const seen = last.get(message);
      if (seen !== undefined && now - seen.at < DIAG_REPEAT_MS) {
        seen.suppressed += 1;
        return;
      }
      last.set(message, { at: now, suppressed: 0 });
      const err = args.find((arg) => arg instanceof Error);
      correlationStore.run({ correlationId: 'otel', requestId: 'otel' }, () => {
        getLogger().warn(
          {
            diagLevel,
            detail: message,
            ...(err !== undefined && { err }),
            ...(seen !== undefined && seen.suppressed > 0 && { suppressed: seen.suppressed }),
          },
          'otel.diag',
        );
      });
    };
  diag.setLogger(
    { error: write('error'), warn: write('warn'), info: quiet, debug: quiet, verbose: quiet },
    { logLevel: DiagLogLevel.WARN, suppressOverrideMessage: true },
  );
}
