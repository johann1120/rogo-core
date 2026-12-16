import { getLogger } from '../logger.js';
import { DatabaseDiagnostics } from '../platform/core/runtime-diagnostics/DatabaseDiagnostics.js';
import { IDLE_TRANSACTION_WARNING_MS } from '../platform/core/runtime-diagnostics/defaults.js';
import { configureRuntimeOperationExecution } from '../platform/core/runtime-diagnostics/operations.js';
import { RuntimeDiagnostics } from '../platform/core/runtime-diagnostics/RuntimeDiagnostics.js';
import { PostgresRuntimeDiagnosticsSource } from '../platform/infrastructure/data/prisma/PostgresRuntimeDiagnosticsSource.js';
import {
  NodeRuntimeSource,
  nodeRuntimeTimer,
} from '../platform/infrastructure/observability/NodeRuntimeSource.js';
import { withClientSpan } from '../platform/infrastructure/otel/tracer.js';
import { currentRunIds, startSweep } from '../run-context.js';
import type { DatabaseRuntime } from '../shared/infrastructure/data/prisma/DatabaseRuntime.js';

export function wireRuntimeDiagnostics(database: DatabaseRuntime, processName: 'api' | 'worker') {
  const log = getLogger();
  configureRuntimeOperationExecution({
    processName,
    sweepRunId: () => currentRunIds().sweepRunId,
    correlationId: () => currentRunIds().correlationId,
    run: (operation, callback) => withClientSpan(operation, {}, callback),
  });
  const runtime = new RuntimeDiagnostics({
    processName,
    source: new NodeRuntimeSource(),
    timer: nodeRuntimeTimer,
    onSample: (snapshot, stalled) => {
      if (stalled) log.warn({ processName, snapshot }, 'runtime.event_loop.stalled');
      else log.debug({ processName, snapshot }, 'runtime.sample');
    },
  });
  const db = new DatabaseDiagnostics({
    source: new PostgresRuntimeDiagnosticsSource(database),
    onSample: (snapshot) => {
      if (
        snapshot.status !== 'fresh' ||
        (snapshot.value?.transactions.oldestIdleMs ?? 0) >= IDLE_TRANSACTION_WARNING_MS
      )
        log.warn({ processName, snapshot }, 'runtime.transactions.warning');
      else log.debug({ processName, snapshot }, 'runtime.transactions.sample');
    },
  });
  runtime.start();
  const watch = startSweep({
    name: 'runtime_transactions',
    intervalMs: 10_000,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: async () => {
      await db.sample();
      if (db.read().status === 'unavailable') throw new Error('Database diagnostics unavailable');
    },
  });
  return {
    runtime: () => runtime.read(),
    database: () => db.read(),
    close: async () => {
      watch.stop();
      db.stop();
      runtime.stop();
      await watch.drain();
    },
    stop: () => {
      watch.stop();
      db.stop();
      runtime.stop();
    },
  };
}
export type ProcessDiagnostics = ReturnType<typeof wireRuntimeDiagnostics>;
