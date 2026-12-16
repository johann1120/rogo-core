// Creates a Temporal Worker that picks up `crWorkflow` + `phaseWorkflow`
// task queue items. The Worker is built from its own NativeConnection
// (separate class from the client-side Connection) but talks to the same
// server (P5-D6). The activities are handed in, already closed over their
// ports (`createActivities(wireWorkerPorts(...))` in src/worker.ts).

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { NativeConnection, Worker, type WorkerInterceptors } from '@temporalio/worker';
import type { Activities } from '../../../change-requests/infrastructure/temporal/activities/index.js';
import { getLogger } from '../../../logger.js';
import {
  otelWorkerInterceptors,
  otelWorkerSinks,
} from '../../../platform/infrastructure/otel/temporalInterceptors.js';
import { auditWorkerInterceptors } from './auditInterceptor.js';
import { failureLogWorkerInterceptors } from './failureLogInterceptor.js';

// The workflow generation interceptor module (`recover_cr`'s restarted runs carry their generation
// to their activities, _plans/change-request-agent-interface.md 4.4), `.js` built, `.ts` under tsx.
// Always bundled: on a first run it passes every activity through untouched.
export function resolveGenerationInterceptorPath(): string {
  for (const ext of ['js', 'ts']) {
    const candidate = fileURLToPath(
      new URL(
        `../../../change-requests/infrastructure/temporal/workflow-generation-interceptor.${ext}`,
        import.meta.url,
      ),
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- constant-derived path
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Could not locate workflow-generation-interceptor next to the worker bootstrap.');
}

// Resolve the workflows entry path. Prefer `.js` (built/prod); fall back to
// `.ts` when running under tsx watch in dev. Temporal's Worker bundles this
// file with its own webpack pipeline; the bundler accepts either extension.
function resolveWorkflowsPath(): string {
  // Paths are derived from import.meta.url + a literal suffix — no user
  // input crosses this boundary. The security/detect-non-literal-fs-filename
  // disables below silence the rule for this constant-derived check.
  const jsPath = fileURLToPath(
    new URL('../../../change-requests/infrastructure/temporal/workflows/index.js', import.meta.url),
  );
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (existsSync(jsPath)) return jsPath;
  const tsPath = fileURLToPath(
    new URL('../../../change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
  );
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (existsSync(tsPath)) return tsPath;
  throw new Error(
    `Could not locate workflows entry near ${jsPath} (no .js or .ts found). ` +
      `Verify the worker bootstrap module ships alongside the workflows/ folder.`,
  );
}

// How long a heartbeat may wait in the worker before it reaches the server — and with it, how long
// a running attempt may go without hearing that its change request was cancelled: Temporal tells an
// activity of a cancel only in the reply to a heartbeat it sends. The SDK holds heartbeats for
// `min(0.8 × heartbeatTimeout, maxHeartbeatThrottleInterval)` (60 s by default; 30 s with no
// heartbeat timeout), so at the agent step's 90 s heartbeat timeout a cancel reached a running step
// up to a minute late — after the cancelled run had closed, as `NOT_FOUND` — or only when the worker
// shut down. 2 s, paired with the agent step's own 2 s beat (`execute-activity.ts`), bounds that to a
// few seconds. The sims run their workers with the same options.
export const HEARTBEAT_THROTTLE_OPTIONS = {
  maxHeartbeatThrottleInterval: '2s',
  defaultHeartbeatThrottleInterval: '2s',
} as const;

export interface WorkerHandles {
  worker: Worker;
  nativeConnection: NativeConnection;
}

export interface CreateWorkerOptions {
  address: string;
  namespace: string;
  taskQueue: string;
}

export async function createWorker(
  options: CreateWorkerOptions,
  activities: Activities,
): Promise<WorkerHandles> {
  const log = getLogger();
  const nativeConnection = await NativeConnection.connect({ address: options.address });

  // I1 — OTel interceptors (activity inbound/outbound + the bundled workflow
  // span interceptor) and the workflow span-exporter sink. Both undefined when
  // OTEL_ENABLED is off, leaving the worker bundle byte-identical to before —
  // so the H4 replay guard is unaffected when tracing is off, and exercises the
  // interceptor-laden bundle in the e2e suite where OTEL_ENABLED is on.
  //
  // audit-pipeline Phase 2 — the audit interceptor is ALWAYS on and listed
  // after OTel's, so it runs inside the activity span. Activity interceptors
  // touch no workflow module, so the bundle stays as above either way.
  //
  // The order is the nesting: the first activity interceptor is the outermost. OTel first, so
  // every other one runs inside the activity span (log lines and audit rows carry its trace id);
  // then the failure-log interceptor (failure-logging-and-diagnosis 2.4/2.5), whose correlation
  // frame then wraps the audit interceptor and the activity function, and whose catch sees the
  // error exactly as the activity threw it; then audit.
  const otel = otelWorkerInterceptors();
  const failureLog = failureLogWorkerInterceptors();
  const audit = auditWorkerInterceptors();
  const interceptors: WorkerInterceptors = {
    ...otel,
    activity: [...(otel?.activity ?? []), ...failureLog.activity, ...audit.activity],
    workflowModules: [...(otel?.workflowModules ?? []), resolveGenerationInterceptorPath()],
  };
  const sinks = otelWorkerSinks();
  const worker = await Worker.create({
    connection: nativeConnection,
    namespace: options.namespace,
    taskQueue: options.taskQueue,
    workflowsPath: resolveWorkflowsPath(),
    activities,
    interceptors,
    // A shutdown's timings, each inside the next (_plans/mvp-rework/01-session-resume.md,
    // Decision 7): 2 s after `shutdown()` Temporal cancels every running activity with
    // `workerShutdown` (the default is 0 s — cancelled at once); the agent step's leash ladder
    // (≤ 5 s), its anchor write and its interrupted result follow; 20 s is when the core gives up
    // on an activity and reports it failed (`WorkerShutdown`). Then `worker.ts`'s own force exit
    // (25 s), then compose's `stop_grace_period` (30 s) before Docker's SIGKILL.
    shutdownGraceTime: '2s',
    shutdownForceTime: '20s',
    ...HEARTBEAT_THROTTLE_OPTIONS,
    ...(sinks ? { sinks } : {}),
  });
  log.info({ taskQueue: options.taskQueue }, 'temporal.worker.started');
  return { worker, nativeConnection };
}
