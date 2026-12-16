import { createServer, type Server } from 'node:http';
import type { DatabaseSample } from '../../core/runtime-diagnostics/DatabaseDiagnostics.js';
import type { RuntimeSample } from '../../core/runtime-diagnostics/RuntimeDiagnostics.js';
import type { DiagnosticSnapshot } from '../../core/runtime-diagnostics/snapshots.js';

export interface RuntimeDiagnosticReaders {
  runtime(): DiagnosticSnapshot<RuntimeSample>;
  database(): DiagnosticSnapshot<DatabaseSample>;
}

// The label set is fixed: no operation IDs, CR/customer IDs, paths or SQL.
export function renderRuntimeMetrics(readers: RuntimeDiagnosticReaders): string {
  const runtime = readers.runtime();
  const database = readers.database();
  const values: string[] = [];
  const emit = (name: string, value: number, labels = ''): void => {
    if (Number.isFinite(value)) values.push(`rogo_runtime_${name}${labels} ${String(value)}`);
  };
  for (const [source, snapshot] of [
    ['node', runtime],
    ['database', database],
  ] as const) {
    emit('sample_available', snapshot.status === 'fresh' ? 1 : 0, `{source="${source}"}`);
    if (snapshot.ageMs !== null)
      emit('sample_age_seconds', snapshot.ageMs / 1000, `{source="${source}"}`);
  }
  if (runtime.value !== null) {
    const node = runtime.value.node;
    emit('rss_bytes', node.rssBytes);
    emit('heap_used_bytes', node.heapUsedBytes);
    emit('external_bytes', node.externalBytes);
    emit('active_handles', node.activeHandles);
    emit('event_loop_max_seconds', node.eventLoopMaxMs / 1000);
    emit('event_loop_p99_seconds', node.eventLoopP99Ms / 1000);
    emit('gc_count', node.gcCount);
    emit('gc_seconds', node.gcDurationMs / 1000);
    emit('operation_intervals_dropped', runtime.value.droppedOperationIntervals);
  }
  if (database.value !== null) {
    for (const [role, pool] of [
      ['application', database.value.applicationPool],
      ['diagnostics', database.value.diagnosticsPool],
    ] as const) {
      emit('pool_max', pool.max, `{pool="${role}"}`);
      emit('pool_total', pool.total, `{pool="${role}"}`);
      emit('pool_idle', pool.idle, `{pool="${role}"}`);
      emit('pool_waiting', pool.waiting, `{pool="${role}"}`);
    }
    const transactions = database.value.transactions;
    emit('transactions', transactions.count);
    emit('idle_transactions', transactions.idleCount);
    emit('oldest_transaction_seconds', transactions.oldestMs / 1000);
    emit('oldest_idle_transaction_seconds', transactions.oldestIdleMs / 1000);
  }
  return `${values.join('\n')}\n`;
}

// A separate bare listener. Callers never mount this handler on the public Express app.
export function createRuntimeMetricsServer(
  readers: RuntimeDiagnosticReaders,
  onError?: (error: unknown) => void,
): Server {
  return createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = renderRuntimeMetrics(readers);
      response
        .writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' })
        .end(body);
    } catch (error) {
      try {
        onError?.(error);
      } catch {
        /* silent-catch-ok: a telemetry sink cannot fail the HTTP process. */
      }
      response.writeHead(503, { 'content-type': 'text/plain' }).end('Runtime metrics unavailable');
    }
  });
}
