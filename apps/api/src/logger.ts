import { AsyncLocalStorage } from 'node:async_hooks';

import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino from 'pino';

import { env } from './env.js';
import { failureEvidence } from './shared/core/domain/failure-evidence.js';

// The ids a frame carries (_plans/run-logging/run-logging-and-error-handling.md, 0.2). The
// logger's mixin writes every one that is set on every line written inside the frame; they are
// entered with `withRunContext` / `withSweep` (`run-context.ts`), never added to a line by hand.
export interface RunIds {
  correlationId?: string | undefined;
  changeRequestId?: string | undefined;
  // The step's record and its attempt (`activity_records`): not Temporal's activity function
  // and retry, which lines name `activityType` / `attempt`.
  activityRecordId?: string | undefined;
  stepActivityType?: string | undefined;
  stepAttempt?: number | undefined;
  stepKey?: string | undefined;
  phaseId?: string | undefined;
  sessionId?: string | undefined;
  harness?: string | undefined;
  workItemId?: string | undefined;
  ticketId?: string | undefined;
  intakeId?: string | undefined;
  customerId?: string | undefined;
  actor?: string | undefined;
  sweep?: string | undefined;
  sweepRunId?: string | undefined;
}

export interface CorrelationContext extends RunIds {
  correlationId: string;
  requestId: string;
  userId?: string;
  // B6 — a mutable accumulator for the unit of work's "canonical" wide-event
  // fields. NOT written onto every log line (the mixin skips it); emitted once,
  // at the end of the unit, via emitCanonical().
  canonical?: Record<string, unknown>;
}

export const correlationStore = new AsyncLocalStorage<CorrelationContext>();

// The keys a logger's own bindings already carry, cached per logger: `bindings()` parses its
// bindings string on every call, and the mixin runs on every line.
const boundKeysCache = new WeakMap<object, { chindings: string; keys: ReadonlySet<string> }>();

function boundKeysOf(logger: pino.Logger): ReadonlySet<string> {
  const chindings = (logger as unknown as Record<symbol, string | undefined>)[
    pino.symbols.chindingsSym
  ];
  if (chindings === undefined || chindings === '') return new Set();
  const cached = boundKeysCache.get(logger);
  if (cached?.chindings === chindings) return cached.keys;
  const keys = new Set(Object.keys(logger.bindings()));
  boundKeysCache.set(logger, { chindings, keys });
  return keys;
}

// Every id of the current frame that the writing logger has not bound itself: a child's explicit
// id (a `crLogger`) wins, the frame fills only what it did not say, and no key is written twice.
// The audit logger is left alone — its envelope carries its own ids.
// The active OTel span's `traceId` / `spanId` go on the line too (run-logging 15.5), so a line
// leads to its trace in Tempo; with OTel off there is no valid span and nothing is added.
function frameFields(_obj: object, _level: number, logger: pino.Logger): object {
  const ctx = correlationStore.getStore();
  const bound = boundKeysOf(logger);
  if (bound.has('kind') && logger.bindings()['kind'] === 'audit') return {};
  const span = trace.getActiveSpan()?.spanContext();
  const trace_: object =
    span !== undefined && isSpanContextValid(span)
      ? { traceId: span.traceId, spanId: span.spanId }
      : {};
  if (ctx === undefined) return trace_;
  const ids = Object.entries(ctx).filter(
    ([key, value]) => key !== 'canonical' && value !== undefined && !bound.has(key),
  );
  return { ...trace_, ...Object.fromEntries(ids) };
}

// `errWithCause`, with every string the error carries scrubbed — its message and stack, a child
// process's `cmd` / `stdout` / `stderr`, simple-git's `task.commands`, an HTTP client's response —
// and each cause the same way: a git error can carry `https://x-access-token:…@` (0.9).
// Each string is bounded too, so an HTTP body on an error never makes a line of megabytes.
const ERR_FIELD_MAX_CHARS = 16_384;

function scrubSerialized(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return failureEvidence(value, ERR_FIELD_MAX_CHARS) ?? value;
  if (value === null || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => scrubSerialized(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, scrubSerialized(field, depth + 1)]),
  );
}

function errSerializer(error: unknown): unknown {
  return scrubSerialized(pino.stdSerializers.errWithCause(error as Error));
}

const baseLogger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'rogo-api', env: env.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  mixin: frameFields,
  // The line's own fields first, the frame's ids after them: a reader that shows a line's start
  // (`pnpm logs`' 400-character body) sees what happened before whose it was. A field on the line
  // still wins over the frame's.
  mixinMergeStrategy: (mergeObject: object, mixinObject: object) => ({
    ...mergeObject,
    ...Object.fromEntries(Object.entries(mixinObject).filter(([key]) => !(key in mergeObject))),
  }),
  // pino serializes an Error only under `err` by default; under any other key it prints `{}`.
  // `error` and `cause` get the same serializer (message, type, stack and the cause chain), so
  // an existing `{ error }` call site logs the failure instead of losing it. New code uses `err`.
  // Each is secret-scrubbed (0.9).
  serializers: {
    err: errSerializer,
    error: errSerializer,
    cause: errSerializer,
  },
  // Pretty ONLY for a bare local run. There is no second stream: whatever goes
  // to stdout is exactly what Alloy scrapes, so pretty output inside a
  // container costs the `level` label (the json stage cannot parse ANSI text)
  // and `pnpm logs errors` goes permanently blind. Every container therefore
  // sets LOG_PRETTY=false (see x-api-env in docker-compose.yml) and reads its
  // logs back through `pnpm logs`, which pretty-prints on the way out.
  ...((env.LOG_PRETTY ?? env.NODE_ENV === 'development')
    ? {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'UTC:yyyy-mm-dd HH:MM:ss.l' },
        },
      }
    : {}),
});

/**
 * The api's logger. The current ALS frame's ids are written on every line by the mixin, when the
 * line is written — so a logger taken outside any frame (at wiring) carries the frame of the
 * line's caller.
 */
export function getLogger(): pino.Logger {
  return baseLogger;
}

/**
 * Run `fn` inside an ALS correlation frame so every `getLogger()` call made
 * within it (including across awaits) is bound to this correlationId. Use at
 * fire-and-forget entry points that inherit no caller frame (socket handlers,
 * the agent-session relay). Mirrors the Temporal-side `withCorrelation`, but
 * generic over sync/async `fn`.
 */
export function runWithCorrelation<T>(correlationId: string, fn: () => T): T {
  return correlationStore.run({ correlationId, requestId: correlationId }, fn);
}

/**
 * A logger bound to one change request: every line it writes carries `changeRequestId` (plus
 * `extra`), on top of the current correlation frame — its own id wins over a frame's. Kept for
 * the callers that hold a logger for one CR; new code enters `withRunContext({ changeRequestId })`
 * (`run-context.ts`) and logs through `getLogger()`.
 */
export function crLogger(changeRequestId: string, extra?: Record<string, unknown>): pino.Logger {
  return getLogger().child({ changeRequestId, ...extra });
}

/**
 * Log a crash, then exit. An uncaught exception or unhandled rejection already ends the process;
 * a listener that only logged would turn that into running on in an unknown state, so this exits
 * after the fatal line. Registered once by each process entry point (index.ts, worker.ts).
 */
export function installCrashHandlers(processName: string): void {
  process.on('uncaughtException', (err, origin) => {
    getLogger().fatal({ err, origin, process: processName }, 'process.uncaught_exception');
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    getLogger().fatal({ err: reason, process: processName }, 'process.unhandled_rejection');
    process.exit(1);
  });
}

// B6 — accumulate fields into the per-frame canonical bag, then emit ONE wide
// line summarizing a unit of work, so the story is in a single searchable line
// instead of scattered fragments. Both are no-ops outside a correlation frame.
// The bag is mutated in place: a `withRunContext` frame inside the unit shares it.
export function setCanonical(fields: Record<string, unknown>): void {
  const ctx = correlationStore.getStore();
  if (!ctx) return;
  ctx.canonical ??= {};
  Object.assign(ctx.canonical, fields);
}

export function emitCanonical(event: string, extra?: Record<string, unknown>): void {
  const ctx = correlationStore.getStore();
  getLogger().info({ canonical: true, ...ctx?.canonical, ...extra }, event);
}

// The audit channel's writer (audit-pipeline Phase 2): `kind: 'audit'`
// bound so Alloy can route the line, and deliberately NO correlation
// fields — the audit envelope carries `correlationId` itself, and a line
// that also had the frame's would write the key twice. The mixin skips a
// logger bound `kind: 'audit'`.
const auditLogger = baseLogger.child({ kind: 'audit' });

export function getAuditLogger(): pino.Logger {
  return auditLogger;
}

export type Logger = pino.Logger;
