// The worker process (architecture-review Phase 4): serves ONE Temporal task
// queue (`rogo-v<WORKFLOW_VERSION>`) with the workflows and the activities.
// Its own container, deliberately NOT under `tsx watch`: an edit to workflow
// code takes effect only on `pnpm worker:restart`, which follows a green
// `pnpm test:replay` — so a save can no longer wedge an in-flight CR.
//
// Wiring: `wireSharedPorts()` (everything both processes need) then
// `wireWorkerPorts()` → `createActivities(ports)`. `wireApiPorts()` is never
// called here, so `IAgentSessionService` is not registered in this process —
// no activity can reach a live interactive session, by construction.
//
// I1 — the tracing import MUST stay first (side-effecting: registers the OTel
// provider before any other module can create a span).

import './tracing.js';

import { createServer } from 'node:http';
import { renderActivityMetrics } from './change-requests/core/ports/ActivityMetrics.port.js';
import { createActivities } from './change-requests/infrastructure/temporal/activities/index.js';
import { env } from './env.js';
import {
  wireLeftoverReaper,
  wireScoringWorkers,
  wireSharedPorts,
  wireWorkerPorts,
} from './infrastructure/wiring.js';
import { getLogger, installCrashHandlers } from './logger.js';
import { renderSubscriptionMetrics } from './models/core/ports/SubscriptionMetrics.port.js';
import { getSubscriptionStore } from './models/core/ports/SubscriptionStore.port.js';
import {
  CR_REAPER_INTERVAL_MS,
  INVARIANT_MONITOR_MAXIMUM_ATTEMPTS,
} from './platform/core/domain/settings/workflow.js';
import { getSettings } from './platform/core/ports/Settings.port.js';
import { renderRuntimeMetrics } from './platform/features/runtime-diagnostics/metrics.js';
import { bootLineFields } from './platform/infrastructure/observability/boot-line.js';
import { ensureInvariantMonitorSchedule } from './platform/infrastructure/temporal/invariantMonitorSchedule.js';
import { stopProcessSweeps } from './run-context.js';
import { getWorkerRestart } from './shared/core/ports/WorkerRestart.port.js';
import { watchWorkerRestart } from './shared/infrastructure/events/RedisWorkerRestart.js';
import { removeAbandonedRunTemps } from './shared/infrastructure/process/run-temp.js';
import { createWorker } from './shared/infrastructure/temporal/TemporalWorkerBootstrap.js';
import { installTemporalRuntimeLogger } from './shared/infrastructure/temporal/temporal-runtime-logger.js';
import { shutdownTracing } from './tracing.js';

// Inside compose's `stop_grace_period` (30 s) and past Temporal's `shutdownForceTime` (20 s,
// TemporalWorkerBootstrap.ts), so an interrupted step's result is reported before the exit
// (_plans/mvp-rework/01-session-resume.md, Decision 7).
const SHUTDOWN_TIMEOUT_MS = 25_000;

// How often the worker looks for a restart request (`recover_cr` on `not_picked_up`).
const RESTART_POLL_MS = 5000;

async function main(): Promise<void> {
  const log = getLogger();
  // A restart request older than this boot was already acted on (by the process before this one).
  const bootAt = new Date();

  // Same umask rule as the api (see index.ts): the worker is the process that
  // writes into worktrees.
  if (env.ROGO_UMASK !== undefined) {
    const previous = process.umask(Number.parseInt(env.ROGO_UMASK, 8));
    log.info(
      { umask: env.ROGO_UMASK, previous: previous.toString(8).padStart(3, '0') },
      'worker.umask.set',
    );
  }

  // The Temporal runtime's logger (pino, core lines forwarded) — before anything can call
  // `Runtime.instance()`: `createWorker()`'s `NativeConnection.connect()` does, and `install()`
  // after that throws. `wireSharedPorts()` opens only a client `Connection`, which does not.
  installTemporalRuntimeLogger();

  await removeAbandonedRunTemps();
  const shared = await wireSharedPorts('worker');
  const activities = createActivities(wireWorkerPorts(shared));

  const workerHandles = await createWorker(
    {
      address: env.TEMPORAL_ADDRESS,
      namespace: env.TEMPORAL_NAMESPACE,
      taskQueue: env.TEMPORAL_TASK_QUEUE,
    },
    activities,
  );

  // J4 — the Temporal-scheduled invariant monitor runs on the queue this
  // worker serves, so this is the process that owns the schedule.
  const stopInvariantSchedule = await ensureInvariantMonitorSchedule(shared.temporalConnection, {
    namespace: env.TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    intervalMs: env.INVARIANT_MONITOR_SCHEDULE_MS,
    maximumAttempts: await getSettings().get(INVARIANT_MONITOR_MAXIMUM_ATTEMPTS),
  });

  // The leftover reaper (box-disk-maintenance 5.9): what an ended CR of this stack left behind —
  // preview, labelled Docker objects, worktrees. Here because this process holds the Docker
  // socket and the source volume. A pass now, then one per interval; drained on shutdown.
  const reaper = wireLeftoverReaper(shared);
  reaper.start();
  const scoring = await wireScoringWorkers(shared);

  // The activity counters, then the subscriptions (subscription-fallback D11)
  // read from their table at scrape time. A table that cannot be read leaves
  // the subscriptions out of this scrape; the activity counters still answer.
  const metricsText = async (): Promise<string> => {
    const subscriptions = await getSubscriptionStore()
      .list()
      .then((rows) => renderSubscriptionMetrics(rows, new Date()))
      .catch((error: unknown) => {
        log.warn({ err: error }, 'worker.metrics.subscriptions_unread');
        return '';
      });
    return renderActivityMetrics() + subscriptions + renderRuntimeMetrics(shared.diagnostics);
  };

  // Liveness for the container healthcheck, and `/metrics` for Prometheus.
  //
  // Both live HERE and not in the api: Temporal activities run in this
  // process, so an api-side `/metrics` would report zero activity spend
  // forever. This is bare `node:http`, so the api's `healthAuthMiddleware`
  // does not apply — the port is not published to the host
  // (`docker-compose.yml`), and Prometheus reaches it over the compose
  // network like every other target.
  const livez = createServer((req, res) => {
    if (req.url === '/metrics') {
      void metricsText().then(
        (body) => {
          res
            .writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' })
            .end(body);
        },
        // A scrape that threw is answered, never left hanging (run-logging 15.5).
        (error: unknown) => {
          log.error({ err: error }, 'worker.metrics.failed');
          res.writeHead(500, { 'content-type': 'text/plain' }).end('metrics failed');
        },
      );
      return;
    }
    if (req.url === '/livez' && workerHandles.worker.getState() === 'RUNNING') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    res.writeHead(503, { 'content-type': 'text/plain' }).end(workerHandles.worker.getState());
  });
  livez.listen(env.WORKER_PORT, () => {
    log.info({ port: env.WORKER_PORT, taskQueue: env.TEMPORAL_TASK_QUEUE }, 'worker.listening');
  });

  let shuttingDown = false;
  let sweepDrain: ReturnType<typeof stopProcessSweeps> | undefined;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'worker.shutdown.start');
    sweepDrain = stopProcessSweeps();
    const forceExit = setTimeout(() => {
      log.error('worker.shutdown.timeout — forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();
    stopRestartWatch();
    // No new reaper pass; a running one ends after the object it is on. Awaited again below,
    // before the clients it uses close.
    void reaper.stop();
    void scoring.stop();
    // Drain: stop polling, let in-flight activities finish, then close.
    workerHandles.worker.shutdown();
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  // "Restart the worker" (_plans/change-request-agent-interface.md 4.4): the api records a request
  // (it has no Docker socket); this process sees one newer than its boot and shuts down the way
  // SIGTERM does — drain, close, exit 0 — and the compose restart policy brings it back. A stack
  // whose worker has no restart policy is left without a worker until it is started again.
  const stopRestartWatch = watchWorkerRestart(getWorkerRestart(), {
    bootAt,
    everyMs: RESTART_POLL_MS,
    onRequest: (request) => {
      log.warn(
        { requestedAt: request.requestedAt, by: request.by, reason: request.reason },
        'worker.restart.requested',
      );
      shutdown('restart_request');
    },
    onError: (error) => {
      log.warn({ err: error }, 'worker.restart.poll_failed');
    },
  });

  // The one boot line (run-logging 15.5): what this worker runs and which loops it started.
  log.info(
    bootLineFields({
      leftoverReaperMs: shared.boot.get(CR_REAPER_INTERVAL_MS),
      invariantScheduleMs: env.INVARIANT_MONITOR_SCHEDULE_MS,
      restartPollMs: RESTART_POLL_MS,
    }),
    'worker.started',
  );

  // Resolves only when the worker has drained after shutdown().
  await workerHandles.worker.run();

  livez.close();
  try {
    // Drained (idempotent; also covers a worker that stopped without a signal).
    await reaper.stop();
    await scoring.stop();
    await stopInvariantSchedule();
    await workerHandles.nativeConnection.close();
    await shared.stopEventDelivery();
    await (sweepDrain ?? stopProcessSweeps());
    shared.diagnostics.stop();
    shared.redisClient.disconnect();
    await Promise.allSettled([
      shared.database.close(),
      shared.temporalConnection.close(),
      shared.sessionToolHost.close(),
    ]);
    await shutdownTracing();
  } catch (cleanupError) {
    log.error({ err: cleanupError }, 'worker.shutdown.cleanup_failed');
    process.exit(1);
  }
  log.info('worker.shutdown.complete');
  process.exit(0);
}

installCrashHandlers('worker');

try {
  await main();
} catch (error: unknown) {
  getLogger().fatal({ err: error }, 'worker.bootstrap_failed');
  process.exit(1);
}
