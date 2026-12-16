// The Temporal runtime's logger, backed by pino (_plans/failure-logging-and-diagnosis.md 2.3).
//
// Without it the SDK writes its own lines ("Activity failed", workflow task completion
// rejections, worker state changes) to stderr as plain text through `DefaultLogger`, and the
// Rust core's warnings never leave the core at all — neither reaches Loki as JSON with a level.
// Installed, every one of them is a pino line on stdout:
//
// - the SDK's TS-side lines, with their meta as fields (`sdkComponent`, `taskQueue`,
//   `activityType`, `workflowId`, …);
// - `wf.log` from workflow code, carried here by the SDK's built-in `__temporal_logger` sink
//   with `workflowId`, `runId` and `workflowType` attached — no custom sink;
// - the core's (Rust) lines at WARN and above, forwarded (`logging.forward`) with
//   `sdkComponent: 'core'`.
//
// A line whose workflow id is a change request's (`cr-<uuid>`, `workflowIdFor`) also carries
// `changeRequestId`, so `pnpm logs` and the CR's own log queries find it.
//
// `Runtime.install` must run before anything calls `Runtime.instance()` — `NativeConnection
// .connect()` and `TestWorkflowEnvironment.create*()` both do — or it throws. `worker.ts`
// installs it first thing, before `createWorker()`.

import type { Logger, LogLevel, LogMetadata } from '@temporalio/common';
import { Runtime } from '@temporalio/worker';
import type pino from 'pino';

import { getLogger } from '../../../logger.js';

// `workflowIdFor` (change-requests/core/domain/workflow-id.ts) writes `cr-${changeRequestId}`,
// and a change request's id is a uuid (prisma `@db.Uuid`).
const CR_WORKFLOW_ID = /^cr-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function pinoLevelOf(level: LogLevel): pino.Level {
  switch (level) {
    case 'TRACE': {
      return 'trace';
    }
    case 'DEBUG': {
      return 'debug';
    }
    case 'WARN': {
      return 'warn';
    }
    case 'ERROR': {
      return 'error';
    }
    default: {
      return 'info';
    }
  }
}

/** The change request a Temporal workflow id belongs to, or undefined when it is not a CR's. */
export function changeRequestIdOf(workflowId: unknown): string | undefined {
  if (typeof workflowId !== 'string') return undefined;
  return CR_WORKFLOW_ID.exec(workflowId)?.[1];
}

function fieldsOf(meta: LogMetadata | undefined): Record<string, unknown> {
  if (meta === undefined) return {};
  // String keys only: the SDK keeps its timestamp under a symbol (`LogTimestamp`), which pino
  // would drop anyway and which says nothing pino's own `time` does not.
  const { err, error, failure, ...rest } = meta as Record<string, unknown>;
  const fields: Record<string, unknown> = Object.fromEntries(Object.entries(rest));

  // An Error under `err`, `error` or `failure` is logged as `err`, the key pino's error
  // serializer (message, type, stack, cause chain) is meant for; a non-Error value keeps its key.
  if (err !== undefined) fields['err'] = err;
  if (!(err instanceof Error) && error instanceof Error) fields['err'] = error;
  else if (error !== undefined) fields['error'] = error;
  if (!(fields['err'] instanceof Error) && failure instanceof Error) fields['err'] = failure;
  else if (failure !== undefined) fields['failure'] = failure;

  if (fields['changeRequestId'] === undefined) {
    // `workflowId` from the TS side and `wf.log`; `workflow_id` from a core line's fields.
    const changeRequestId = changeRequestIdOf(fields['workflowId'] ?? fields['workflow_id']);
    if (changeRequestId !== undefined) fields['changeRequestId'] = changeRequestId;
  }
  return fields;
}

/**
 * A Temporal `Logger` that writes through pino. `target` is read per line so a line logged inside a
 * correlation context carries it (`getLogger()`); tests pass their own.
 */
export function createTemporalRuntimeLogger(target: () => pino.Logger = getLogger): Logger {
  const log = (level: LogLevel, message: string, meta?: LogMetadata): void => {
    target()[pinoLevelOf(level)](fieldsOf(meta), message);
  };
  return {
    log,
    trace: (message, meta) => {
      log('TRACE', message, meta);
    },
    debug: (message, meta) => {
      log('DEBUG', message, meta);
    },
    info: (message, meta) => {
      log('INFO', message, meta);
    },
    warn: (message, meta) => {
      log('WARN', message, meta);
    },
    error: (message, meta) => {
      log('ERROR', message, meta);
    },
  };
}

let installed = false;

/**
 * Installs the pino-backed logger as the Temporal runtime's, with the core's WARN-and-above lines
 * forwarded to it. Once per process: a second call is a no-op. Returns whether this call installed
 * it. A runtime that already exists (something called `Runtime.instance()` first) cannot take it;
 * that is logged as an error and the SDK's default logger stays — the worker still starts.
 */
export function installTemporalRuntimeLogger(target: () => pino.Logger = getLogger): boolean {
  if (installed) return false;
  installed = true;
  try {
    Runtime.install({
      logger: createTemporalRuntimeLogger(target),
      telemetryOptions: {
        // `filter` sets what the core emits; `forward: {}` sends it to `logger` above instead of
        // the console (`forward.level` is deprecated in favour of `filter`).
        logging: { filter: { core: 'WARN', other: 'WARN' }, forward: {} },
      },
    });
    return true;
  } catch (error: unknown) {
    target().error({ err: error }, 'temporal.runtime_logger.not_installed');
    return false;
  }
}
