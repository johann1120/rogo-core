import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { expect, it } from 'vitest';
import { DatabaseDiagnostics } from '../../../src/platform/core/runtime-diagnostics/DatabaseDiagnostics.js';
import { RuntimeOperations } from '../../../src/platform/core/runtime-diagnostics/operations.js';
import { RuntimeDiagnostics } from '../../../src/platform/core/runtime-diagnostics/RuntimeDiagnostics.js';
import { PostgresRuntimeDiagnosticsSource } from '../../../src/platform/infrastructure/data/prisma/PostgresRuntimeDiagnosticsSource.js';
import {
  NodeRuntimeSource,
  nodeRuntimeTimer,
} from '../../../src/platform/infrastructure/observability/NodeRuntimeSource.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { runtimeDatabaseDiagnosticsContract } from '../../port-contracts/RuntimeDatabaseDiagnostics.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

it('samples its exact process through the one diagnostics slot while its application pool is exhausted', async () => {
  const pools: pg.Pool[] = [];
  const runtime = new DatabaseRuntime(
    { connectionString, processName: 'diagnostics-proof/api', applicationPoolMax: 1 },
    {
      pool: (config) => {
        const pool = new pg.Pool(config);
        pools.push(pool);
        return pool;
      },
    },
  );
  const other = new DatabaseRuntime({
    connectionString,
    processName: 'diagnostics-proof/worker',
    applicationPoolMax: 1,
  });
  await Promise.all([runtime.start(), other.start()]);
  const application = pools[0];
  if (!application) throw new Error('Missing application pool');
  const held = await application.connect();
  const adapter = await other.adapterFactory.connect();
  const transaction = await adapter.startTransaction();
  let blocked: Promise<unknown> | undefined;
  try {
    await held.query('BEGIN');
    await held.query('SELECT 1');
    blocked = runtime.prisma.$queryRaw`SELECT 1`.then((value) => value);
    await pause(20);
    expect(runtime.applicationState().waiting).toBe(1);
    const start = performance.now();
    const sample = await new PostgresRuntimeDiagnosticsSource(runtime).sample();
    const elapsedMs = performance.now() - start;
    expect(sample.applicationPool).toMatchObject({ max: 1, total: 1, idle: 0, waiting: 1 });
    expect(sample.diagnosticsPool.max).toBe(1);
    expect(sample.transactions).toMatchObject({ count: 1, idleCount: 1 });
    expect(sample.transactions.oldestIdleMs).toBeGreaterThan(0);
    expect(JSON.stringify(sample)).not.toContain('SELECT');
    // biome-ignore lint/suspicious/noConsole: retained real-adapter measurements.
    console.info(JSON.stringify({ proof: 'diagnostics-independent-pool', elapsedMs, sample }));
  } finally {
    await held.query('ROLLBACK');
    held.release();
    await blocked;
    await transaction.rollback();
    await adapter.dispose();
    await Promise.all([runtime.close(), other.close()]);
  }
});

it('retains a real sample as stale/unavailable and disables late reads without additional queries', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'diagnostics-proof/freshness',
    applicationPoolMax: 1,
  });
  let time = 100;
  const diagnostics = new DatabaseDiagnostics({
    source: new PostgresRuntimeDiagnosticsSource(runtime),
    clock: () => time,
    staleAfterMs: 50,
  });
  try {
    await runtime.start();
    await diagnostics.sample();
    expect(diagnostics.read().status).toBe('fresh');
    time = 151;
    expect(diagnostics.read().status).toBe('stale');
    await runtime.close();
    await diagnostics.sample();
    expect(diagnostics.read()).toMatchObject({
      status: 'unavailable',
      value: { applicationPool: { max: 1 } },
    });
    diagnostics.stop();
    await diagnostics.sample();
    expect(diagnostics.read().status).toBe('disabled');
  } finally {
    diagnostics.stop();
    await runtime.close();
  }
});

it('enforces the diagnostics connection native statement deadline', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'diagnostics-proof/deadline',
    applicationPoolMax: 1,
  });
  try {
    const started = performance.now();
    await expect(runtime.queryDiagnostics('SELECT pg_sleep(5)')).rejects.toThrow();
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(3000);
    // biome-ignore lint/suspicious/noConsole: retained real-adapter measurements.
    console.info(JSON.stringify({ proof: 'diagnostics-deadline', elapsedMs }));
  } finally {
    await runtime.close();
  }
});

it('measures real Node delay and sampling overhead without assigning a stall to one overlapping operation', async () => {
  const source = new NodeRuntimeSource();
  const operations = new RuntimeOperations();
  const diagnostics = new RuntimeDiagnostics({
    processName: 'diagnostics-proof/node',
    source,
    timer: nodeRuntimeTimer,
    operations,
    intervalMs: 60_000,
  });
  diagnostics.start();
  try {
    const request = operations.begin({
      id: 'proof-request',
      kind: 'request',
      operation: 'controlled_request',
      correlationId: 'request',
    });
    const sweep = operations.begin({
      id: 'proof-sweep',
      kind: 'sweep',
      operation: 'controlled_sweep',
      correlationId: 'sweep',
    });
    await pause(30);
    const until = performance.now() + 80;
    while (performance.now() < until) {
      /* controlled loop stall, local probe only */
    }
    await pause(30);
    diagnostics.sample();
    const snapshot = diagnostics.read();
    expect(snapshot.value?.node.eventLoopMaxMs).toBeGreaterThan(40);
    expect(snapshot.value?.overlappingOperations.map((op) => op.id)).toEqual(
      expect.arrayContaining(['proof-request', 'proof-sweep']),
    );
    request();
    sweep();
    const started = performance.now();
    for (let i = 0; i < 1000; i++) diagnostics.sample();
    const overheadMs = performance.now() - started;
    // biome-ignore lint/suspicious/noConsole: retained real-adapter measurements.
    console.info(
      JSON.stringify({
        proof: 'diagnostics-node',
        delayMs: snapshot.value?.node.eventLoopMaxMs,
        samples: 1000,
        overheadMs,
        microsecondsPerSample: (overheadMs * 1000) / 1000,
      }),
    );
    diagnostics.stop();
    diagnostics.sample();
    expect(diagnostics.read().status).toBe('disabled');
  } finally {
    diagnostics.stop();
  }
});

runtimeDatabaseDiagnosticsContract('PostgreSQL diagnostics source', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'shared-diagnostics-contract',
    applicationPoolMax: 1,
  });
  await runtime.start();
  const source = new PostgresRuntimeDiagnosticsSource(runtime);
  let collections = 0;
  return {
    diagnostics: new DatabaseDiagnostics({
      source: {
        sample: () => {
          collections++;
          return source.sample();
        },
      },
    }),
    collections: () => collections,
    close: () => runtime.close(),
  };
});
