// I1 — MUST be first: registers the OTel TracerProvider + W3C propagator (when
// OTEL_ENABLED) before any other module can create a span. Side-effecting import.

import { getSiteStreams } from './platform/features/middleware/site-stream.js';
import { getRequestSignals } from './work-tracking/core/ports/RequestSignals.port.js';
import './tracing.js';

import { createServer, type Server } from 'node:http';
import { CatalogRogoTools } from './agent-execution/core/conversations/run-tools-guard.js';
import { getAgentSessionBridge } from './agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { findHostedSessions } from './agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { startTraceRetentionSweep } from './agent-execution/infrastructure/data/prisma/traceRetention.js';
import { ConversationSignalConsumer } from './agent-execution/infrastructure/events/ConversationSignalConsumer.js';
import { serveRogoTools } from './agent-execution/infrastructure/events/RedisRogoTools.js';
import { getIntakeService } from './change-requests/core/cr-intake/IntakeService.js';
import { startTypicalTimesRefresh } from './change-requests/core/pipeline/in-flight/typical-times.js';
import { startIntakeCheckoutSweep } from './change-requests/features/cr-intake/checkout-sweep.js';
import { startReconciler } from './change-requests/features/github/reconciler.js';
import { IntakeWorkItemConsumer } from './change-requests/infrastructure/events/IntakeWorkItemConsumer.js';
import { getDispatchService } from './dispatch/core/DispatchService.js';
import { getInFlightService } from './dispatch/core/in-flight/InFlightService.js';
import { startDispatchLoop } from './dispatch/core/loop.js';
import { getDispatchPulse } from './dispatch/core/pulse.js';
import { env } from './env.js';
import { getFunctionalAreaStore } from './governance/core/code-map-driven-governance/functional-area-store.js';
import { startFunctionalAreaRefresh } from './governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import {
  type InfrastructureHandles,
  wireApiPorts,
  wireSharedPorts,
} from './infrastructure/wiring.js';
import { getLogger, installCrashHandlers } from './logger.js';
import { AGENT_APPROVAL_SWEEP_MS } from './platform/core/domain/settings/agent-approvals.js';
import { AGENT_SIGNAL_SWEEP_MS } from './platform/core/domain/settings/agent-interface.js';
import {
  ATTACHMENT_SWEEP_INTERVAL_MS,
  ATTACHMENT_UNREFERENCED_RETENTION_HOURS,
} from './platform/core/domain/settings/attachments.js';
import { BOT_HOOK_DISPATCH_MS } from './platform/core/domain/settings/bot-hooks.js';
import { FUNCTIONAL_AREA_REFRESH_INTERVAL_MS } from './platform/core/domain/settings/code-map.js';
import { DISPATCH_SWEEP_MS } from './platform/core/domain/settings/dispatcher.js';
import {
  SOCKETIO_PING_INTERVAL_MS,
  SOCKETIO_PING_TIMEOUT_MS,
} from './platform/core/domain/settings/events-plumbing.js';
import { BASE_CONFLICT_PROPOSE_MS } from './platform/core/domain/settings/review-and-ship.js';
import { RUN_AUDIT_SWEEP_INTERVAL_MS } from './platform/core/domain/settings/run-audit.js';
import { RUN_RECORD_SWEEP_INTERVAL_MS } from './platform/core/domain/settings/run-record.js';
import { RUN_RETROSPECTIVE_RECONCILE_MS } from './platform/core/domain/settings/run-retrospectives.js';
import { TARGET_CHAT_SWEEP_INTERVAL_MS } from './platform/core/domain/settings/target-chat.js';
import {
  AGENT_TRACE_RETENTION_DAYS,
  AGENT_TRACE_SWEEP_INTERVAL_MS,
} from './platform/core/domain/settings/traces.js';
import { WORK_SIGNAL_SWEEP_MS } from './platform/core/domain/settings/work-agent-interface.js';
import { WEBHOOK_RECONCILE_INTERVAL_MS } from './platform/core/domain/settings/workflow.js';
import { startInvariantMonitor } from './platform/features/invariants/invariantMonitor.js';
import { createSocketJwtVerifier } from './platform/features/middleware/socketJwtVerifier.js';
import { createRuntimeMetricsServer } from './platform/features/runtime-diagnostics/metrics.js';
import { bootLineFields } from './platform/infrastructure/observability/boot-line.js';
import { startSiteListener } from './platform/infrastructure/site/site-listener.js';
import { stopProcessSweeps } from './run-context.js';
import { startAnalysisCheckoutSweep } from './run-insights/core/run-analysis/model/checkout-sweep.js';
import { getRunAnalysisService } from './run-insights/core/run-analysis/RunAnalysisService.js';
import { buildExpressApp, buildSiteApp } from './server.js';
import { Viewer } from './shared/core/domain/access-scope.js';
import type { RealtimeHandle } from './shared/infrastructure/events/realtime/setupRealtime.js';
import { setupRealtime } from './shared/infrastructure/events/realtime/setupRealtime.js';
import { attachRedisLogging } from './shared/infrastructure/events/redis/attachRedisLogging.js';
import type { ConsumerLifecycle } from './shared/infrastructure/events/startConsumers.js';
import { startConsumers } from './shared/infrastructure/events/startConsumers.js';
import { removeAbandonedRunTemps } from './shared/infrastructure/process/run-temp.js';
import { shutdownTracing } from './tracing.js';
import { startAttachmentSweep } from './work-tracking/core/attachments/sweep.js';
import { getAttachments } from './work-tracking/core/ports/Attachments.port.js';

const SIGNALS = Viewer.rogo('a request signal reports the work it follows');

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const log = getLogger();

  // Before anything touches DATA_DIR. Under the host bind-mount the api shares
  // its worktree tree with real unix accounts over SSH, and the default 022
  // mask makes every file git writes group-read-only — the dev cannot commit
  // in their own worktree. Unset leaves the OS default untouched, so this is a
  // no-op for the named-volume stack. See _plans/vscode-remote-sessions.md.
  if (env.ROGO_UMASK !== undefined) {
    const previous = process.umask(Number.parseInt(env.ROGO_UMASK, 8));
    log.info(
      { umask: env.ROGO_UMASK, previous: previous.toString(8).padStart(3, '0') },
      'app.umask.set',
    );
  }

  await removeAbandonedRunTemps();

  // The api process: shared ports + the api-only ones (live sessions, drop
  // store, flight recorder). The Temporal WORKER is its own process now —
  // src/worker.ts, compose service `worker` (architecture-review Phase 4).
  const shared = await wireSharedPorts('api');
  const api = wireApiPorts(shared);
  const handles: InfrastructureHandles = { ...shared, ...api };
  // The restart-effect settings as read at boot: a global database override wins over env
  // (settings-registry 6.2).
  const { boot } = handles;

  const metrics = createRuntimeMetricsServer(shared.diagnostics, (error) => {
    log.warn({ err: error }, 'runtime.metrics.unavailable');
  });
  metrics.on('error', (error) => {
    log.warn({ err: error }, 'runtime.metrics.listener_failed');
  });
  metrics.listen(env.API_METRICS_PORT, '0.0.0.0');
  const app = buildExpressApp();

  // Phase 6 — explicit http.Server so Socket.io can attach to the same port.
  const httpServer = createServer(app);

  // Built once at boot so the remote JWKS is fetched and cached a single time
  // rather than per handshake. It only fires when bypass is off, which in
  // practice means production — dev runs with AUTH_BYPASS and short-circuits
  // inside the middleware.
  const realtime = setupRealtime({
    httpServer,
    verifier: createSocketJwtVerifier({
      issuer: env.AUTH0_ISSUER,
      audience: env.AUTH0_AUDIENCE,
    }),
    ping: {
      intervalMs: boot.get(SOCKETIO_PING_INTERVAL_MS),
      timeoutMs: boot.get(SOCKETIO_PING_TIMEOUT_MS),
    },
  });

  // Conversations about runs (run-analysis-service 7.2): what a turn was answering when the api
  // stopped has no answer coming.
  await getRunAnalysisService().recoverConversations();
  // Target chats (_plans/target-chat-and-attachments.md, 3.6): none holds a session now; each waits
  // for its next message.
  await handles.targetChat.recover();
  // Agent approvals (_plans/change-request-agent-interface.md, 2.4): an approved call a restart
  // interrupted is recovered by its execution id, and pending requests past their expiry expire.
  // Off the boot path: it logs what it did, and the sweep tries again.
  void handles.agentApprovals.sweep().catch((error: unknown) => {
    log.warn({ err: error }, 'agent_approvals.boot_sweep.failed');
  });

  // Stage 4 (7c) — the Dispatcher: woken by the consumers on every change of a customer's work,
  // and a sweep for what events do not announce. Disabled sweep when the interval is 0.
  const dispatch = startDispatchLoop(
    getDispatchService(),
    boot.get(DISPATCH_SWEEP_MS),
    (message, fields) => {
      log.warn(fields, message);
    },
    // Its heartbeat, for the `dispatch.heartbeat` check (_plans/dispatcher-keeps-work-moving.md 6.3).
    getDispatchPulse(),
  );

  const consumers = await startConsumers({
    redis: handles.redisClient,
    consumerHostname: env.HOSTNAME,
    onInFlightChanged: (customerId) => {
      getInFlightService().invalidate(customerId);
      getDispatchService().invalidate(customerId);
    },
    onInFlightSubject: (customerId, subject, created) => {
      void getRequestSignals().subject(customerId, subject, created, SIGNALS);
    },
    onDispatchWork: (customerId) => {
      dispatch.wake(customerId);
    },
    runRecorder: handles.runRecording.consumer,
    runRetrospectives: handles.runRetrospectives.consumer,
    runAudit: handles.runAudit.consumer,
    botHooks: handles.botHooks.consumer,
    decisions: handles.decisions.consumer,
    stepInEnds: handles.stepIns.consumer,
    agentSignals: handles.agentSignals.consumer,
    workSignalWatch: handles.workSignals.consumer,
    ticketStatus: handles.productTicketStatus.consumer,
    workPolicy: handles.productWorkPolicy.consumer,
    // 02-base-conversation A5: an intake's work signal told to its conversation's room.
    conversationSignals: new ConversationSignalConsumer({
      emit: async (key, body) => {
        await getAgentSessionBridge()?.emitTransient(key, body);
      },
      logger: getLogger(),
    }),
    intakeWorkItems: new IntakeWorkItemConsumer({
      workItemChanged: (customerId, workItemId) =>
        getIntakeService().workItemChanged(customerId, workItemId),
      logger: getLogger(),
    }),
  });
  const stopRogoTools = serveRogoTools({
    tools: new CatalogRogoTools(),
    client: handles.redisClient,
    blocking: attachRedisLogging(handles.redisClient.duplicate(), 'run_tools'),
    logger: log,
  });
  // Park triage (_plans/jev/jev-pilots-implementation.md 4.2): every blocked change request whose
  // current park has no row is triaged now — a park the consumer missed, or one from before its
  // group existed. Off the boot path: it logs what it did.
  void handles.decisions.backstop();
  // Agent signals (_plans/change-request-agent-interface.md, 5.3): a signal written before a crash
  // and never published is published now. Off the boot path: the sweep tries again.
  void handles.agentSignals.relay();
  // Work signals (_plans/work-tracking-agent-interface.md, 4.3): the same for `work.signal.*`, on
  // their own lane.
  void handles.workSignals.relay();

  // Run records (_plans/cr-retro/run-analysis-service.md, 4.5): the sweeper captures what the
  // consumer missed, seals every ended CR and relays the sealed outbox. 0 disables it.
  const stopRunRecordSweep = handles.runRecording.startSweep();
  // Run retrospectives (_plans/cr-retro/run-retrospective-service.md, 4.4): the reconciler starts
  // queued ones, automatic ones one at a time, and announces ended ones. 0 disables it.
  const stopRetrospectiveReconcile = handles.runRetrospectives.startReconcile();
  // The run audit (_plans/cr-retro/run-audit-service.md, 3.4): the sweeper audits sealed records
  // the consumer missed and finishes a crashed caller's claim. 0 disables it.
  const stopRunAuditSweep = handles.runAudit.startSweep();
  // Bot hooks (_plans/cr-retro/improvement-bot.md, 2.4): the dispatcher posts due deliveries,
  // signed, and retries the failed ones. 0 disables it.
  const stopBotHookDispatch = handles.botHooks.startDispatch();
  // A merge conflict's proposals (_plans/merge-conflict-with-main.md 2.4): Claude proposes a fix
  // for every conflict of a stored merge conflict, one at a time, under a lease. 0 disables it.
  const stopBaseConflictPropose = handles.baseConflicts.startPropose();
  // The analyses' checkouts no open analysis holds (run-analysis-service 6.2): at boot, then
  // every six hours.
  const stopAnalysisCheckoutSweep = startAnalysisCheckoutSweep(
    handles.runAnalysisCheckouts,
    { list: (filter) => getRunAnalysisService().listAnalyses(filter) },
    log,
  );

  // Git-derived done-ness: the reconcile timer re-evaluates every pending
  // step at its CR branch head. Required — there is no off switch.
  const stopReconciler = startReconciler(boot.get(WEBHOOK_RECONCILE_INTERVAL_MS));

  // G7 retention — sweep captured agent turns past the TTL (capture-aware). Disabled when the
  // interval or retention is 0.
  const stopTraceSweep = startTraceRetentionSweep(
    boot.get(AGENT_TRACE_SWEEP_INTERVAL_MS),
    boot.get(AGENT_TRACE_RETENTION_DAYS),
  );

  // Attachments nothing links to (_plans/target-chat-and-attachments.md, 1.3): retention, at boot
  // and hourly, one pass at a time across processes. Disabled when either knob is 0.
  const stopAttachmentSweep = startAttachmentSweep(
    getAttachments(),
    boot.get(ATTACHMENT_SWEEP_INTERVAL_MS),
    boot.get(ATTACHMENT_UNREFERENCED_RETENTION_HOURS),
    log,
  );

  // Transcripts a dead worker left uncopied (one-cr-store 7.3), copied into the CR store under a
  // lease, on the run record sweep's interval. 0 disables it.
  const stopProductAttachments = handles.productAttachments.start();
  const stopProductAreaSynchronization = handles.productAreaSynchronization.start();
  const stopProductTicketTriage = handles.productTicketTriage.start();
  const stopProductWorkPolicy = handles.productWorkPolicy.start();
  const stopTranscriptSweep = handles.transcripts.startSweep();

  // Target chats idle past TARGET_CHAT_IDLE_MINUTES close, under a lease (3.6). 0 disables it.
  const stopTargetChatSweep = handles.targetChat.startSweep();

  // Agent approvals (2.4, 2.6): expiry and recovery, one pass at a time across processes. 0
  // disables it.
  const stopApprovalSweep = handles.agentApprovals.startSweep();

  // Agent signals (5.1): the time-based causes, the ends no event announced, and the unpublished
  // signals, once a minute. 0 disables it.
  const stopAgentSignalSweep = handles.agentSignals.startSweep();

  // Work signals (4.2): every open work item recomputed — stale work, and any cause no event
  // announced — and the unpublished signals published, under a lease. 0 disables it.
  const stopWorkSignalSweep = handles.workSignals.startSweep();

  // The functional area store's refresh: every repository's code map re-read
  // from its default branch. Disabled when the interval is 0.
  const stopAreaRefresh = startFunctionalAreaRefresh(
    getFunctionalAreaStore(),
    boot.get(FUNCTIONAL_AREA_REFRESH_INTERVAL_MS),
  );

  // Stage 2 chunk 4e — change request intake's checkouts that no open intake
  // holds, removed at boot and daily.
  const stopIntakeCheckoutSweep = startIntakeCheckoutSweep();

  // The conversations' workspaces (_plans/chats-read-code.md, 1.6): the checkouts of this stack's
  // conversations closed over a week ago, released at boot and every six hours.
  const stopWorkspaceSweep = handles.conversationWorkspaces.startSweep();

  // Stage 3 (6a) — PipelineView's typical step times, for "slow": read now,
  // then hourly.
  const stopTypicalTimes = startTypicalTimesRefresh(handles.typicalTimes);

  // J4 — continuous invariant monitor. Disabled when the interval is 0. (The
  // Temporal-scheduled mode lives in the worker, which serves its queue.)
  const stopInvariantMonitor = startInvariantMonitor(env.INVARIANT_MONITOR_INTERVAL_MS);

  httpServer.listen(env.PORT, () => {
    log.info({ port: env.PORT }, 'app.listening');
  });
  const stopSiteListener = startSiteListener(env, buildSiteApp, (port, host) => {
    log.info({ port, host }, 'site.listening');
  });

  // The one boot line (run-logging 15.5): what this api runs and which loops it started.
  log.info(
    bootLineFields({
      dispatchSweepMs: boot.get(DISPATCH_SWEEP_MS),
      webhookReconcileMs: boot.get(WEBHOOK_RECONCILE_INTERVAL_MS),
      agentTraceSweepMs: boot.get(AGENT_TRACE_SWEEP_INTERVAL_MS),
      attachmentSweepMs: boot.get(ATTACHMENT_SWEEP_INTERVAL_MS),
      functionalAreaRefreshMs: boot.get(FUNCTIONAL_AREA_REFRESH_INTERVAL_MS),
      runRecordSweepMs: boot.get(RUN_RECORD_SWEEP_INTERVAL_MS),
      runAuditSweepMs: boot.get(RUN_AUDIT_SWEEP_INTERVAL_MS),
      runRetrospectiveReconcileMs: boot.get(RUN_RETROSPECTIVE_RECONCILE_MS),
      botHookDispatchMs: boot.get(BOT_HOOK_DISPATCH_MS),
      baseConflictProposeMs: boot.get(BASE_CONFLICT_PROPOSE_MS),
      targetChatSweepMs: boot.get(TARGET_CHAT_SWEEP_INTERVAL_MS),
      agentApprovalSweepMs: boot.get(AGENT_APPROVAL_SWEEP_MS),
      agentSignalSweepMs: boot.get(AGENT_SIGNAL_SWEEP_MS),
      workSignalSweepMs: boot.get(WORK_SIGNAL_SWEEP_MS),
      invariantMonitorMs: env.INVARIANT_MONITOR_INTERVAL_MS,
      socketPingMs: boot.get(SOCKETIO_PING_INTERVAL_MS),
    }),
    'app.started',
  );

  // Chunk 4b — no process holds a hosted session after a restart. Every one this api left —
  // live with no live holder, or parked as it shut down — is parked now, and each feature decides
  // what to open again (a CR's ticket waits for its person, as before). After `listen` and off
  // the boot path (_plans/mvp-rework/01-session-resume.md, Decision 7): a reopen is a background
  // open, which may wait out a dead previous boot's session lease.
  // The workspaces of the conversations those sessions belonged to are released (a session the api
  // stopped under was parked with `shutdown`, which releases nothing; _plans/chats-read-code.md
  // 1.6): the next open checks the code out again.
  void findHostedSessions()
    ?.recover()
    .then((rows) => {
      handles.conversationWorkspaces.releaseRecovered(rows.map((row) => row.key));
    })
    .catch((error: unknown) => {
      log.warn({ err: error }, 'agent_session.recover.failed');
    });

  installShutdownHandlers(
    httpServer,
    handles,
    realtime,
    consumers,
    stopReconciler,
    stopTraceSweep,
    stopAttachmentSweep,
    stopInvariantMonitor,
    stopAreaRefresh,
    stopIntakeCheckoutSweep,
    stopTypicalTimes,
    () => {
      getSiteStreams().closeAll();
      stopSiteListener?.();
      metrics.close();
      dispatch.stop();
      stopRunRecordSweep();
      stopRetrospectiveReconcile();
      stopRunAuditSweep();
      stopBotHookDispatch();
      stopBaseConflictPropose();
      stopAnalysisCheckoutSweep();
      stopTargetChatSweep();
      stopTranscriptSweep();
      stopProductAttachments();
      stopProductAreaSynchronization();
      stopProductTicketTriage();
      stopProductWorkPolicy();
      stopApprovalSweep();
      stopAgentSignalSweep();
      stopWorkSignalSweep();
      stopWorkspaceSweep();
    },
    stopRogoTools,
  );
}

function installShutdownHandlers(
  server: Server,
  handles: InfrastructureHandles,
  realtime: RealtimeHandle,
  consumers: ConsumerLifecycle,
  stopReconciler: () => void,
  stopTraceSweep: () => void,
  stopAttachmentSweep: () => void,
  stopInvariantMonitor: () => void,
  stopAreaRefresh: () => void,
  stopIntakeCheckoutSweep: () => void,
  stopTypicalTimes: () => void,
  // The Dispatcher's loop, and the run record sweeper with it.
  stopDispatch: () => void,
  stopRogoTools: () => Promise<void>,
): void {
  let shuttingDown = false;
  const log = getLogger();

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    log.info({ signal }, 'app.shutdown.start');
    const sweepDrain = stopProcessSweeps();
    const forceExit = setTimeout(() => {
      log.error('app.shutdown.timeout — forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    server.close((closeError) => {
      void (async (): Promise<void> => {
        try {
          // Order: stop accepting new (HTTP done above) → close sockets →
          // stop consuming → tear down storage. Each step is independent
          // enough that one hanging shouldn't poison the whole shutdown — the
          // 10s force-exit watchdog above wins.
          stopReconciler();
          stopTraceSweep();
          stopAttachmentSweep();
          stopInvariantMonitor();
          stopAreaRefresh();
          stopIntakeCheckoutSweep();
          stopTypicalTimes();
          stopDispatch();
          await stopRogoTools();
          // Every hosted session parked, its harness closed and its lease released, while the
          // database is still there to write it (01-session-resume, intended change 3).
          await findHostedSessions()?.shutdown();
          await realtime.close();
          await consumers.stopAll();
          await handles.stopEventDelivery();
          await sweepDrain;
          handles.diagnostics.stop();
          handles.redisClient.disconnect();
          await Promise.allSettled([
            handles.database.close(),
            handles.temporalConnection.close(),
            handles.sessionToolHost.close(),
          ]);
          // I1 — flush + shut the tracer provider so no batched spans are lost.
          await shutdownTracing();
        } catch (cleanupError) {
          log.error({ err: cleanupError }, 'app.shutdown.cleanup_failed');
        }

        if (closeError) {
          log.error({ err: closeError }, 'app.shutdown.server_close_failed');
          process.exit(1);
        }
        log.info('app.shutdown.complete');
        process.exit(0);
      })();
    });
  };

  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
}

installCrashHandlers('api');

try {
  await main();
} catch (error: unknown) {
  // `err`, not `error`: pino serializes an Error only under its `err` key —
  // under any other key an Error logs as `{}` and the cause is lost exactly
  // when it matters most.
  getLogger().fatal({ err: error }, 'app.bootstrap_failed');
  process.exit(1);
}
