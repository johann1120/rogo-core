import { readFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { RuntimeDiagnosticsReadinessCheck } from '../../../src/platform/core/health/RuntimeDiagnosticsReadinessCheck.js';
import {
  createRuntimeMetricsServer,
  renderRuntimeMetrics,
} from '../../../src/platform/features/runtime-diagnostics/metrics.js';
import { onLoopback } from '../../_helpers/loopback.js';

const readers = () => ({
  runtime: vi.fn(() => ({
    status: 'fresh' as const,
    sampledAt: 100,
    ageMs: 10,
    value: {
      processName: 'worker',
      windowStartedAt: 0,
      windowEndedAt: 100,
      node: {
        rssBytes: 100,
        heapUsedBytes: 50,
        externalBytes: 5,
        activeHandles: 3,
        eventLoopMaxMs: 250,
        eventLoopP99Ms: 100,
        gcCount: 2,
        gcDurationMs: 4,
      },
      overlappingOperations: [
        {
          id: 'private-id',
          kind: 'request' as const,
          operation: 'request',
          startedAt: 1,
          endedAt: 2,
        },
      ],
      droppedOperationIntervals: 1,
    },
  })),
  database: vi.fn(() => ({
    status: 'stale' as const,
    sampledAt: 100,
    ageMs: 50_000,
    value: {
      applicationPool: { applicationName: 'secret-app', max: 10, total: 10, idle: 0, waiting: 4 },
      diagnosticsPool: { applicationName: 'secret-diag', max: 1, total: 1, idle: 1, waiting: 0 },
      transactions: { count: 1, idleCount: 1, oldestMs: 12_000, oldestIdleMs: 11_000 },
    },
  })),
});

describe('runtime snapshot presentation', () => {
  it('metrics preserves stale values with explicit freshness and bounded labels', () => {
    const source = readers();
    const text = renderRuntimeMetrics(source);
    expect(text).toContain('rogo_runtime_sample_available{source="database"} 0');
    expect(text).toContain('rogo_runtime_pool_waiting{pool="application"} 4');
    expect(text).toContain('rogo_runtime_event_loop_max_seconds 0.25');
    expect(text).not.toMatch(/private-id|secret-app|secret-diag|worker/);
    expect(source.runtime).toHaveBeenCalledTimes(1);
    expect(source.database).toHaveBeenCalledTimes(1);
  });
  it('readiness uses only the same snapshots and remains nonblocking', async () => {
    const source = readers();
    const node = new RuntimeDiagnosticsReadinessCheck('runtime.node', 'Runtime', source.runtime);
    const db = new RuntimeDiagnosticsReadinessCheck(
      'runtime.transactions',
      'Transactions',
      source.database,
    );
    expect(node.blocking).toBe(false);
    expect(await node.run()).toMatchObject({
      passed: false,
      detail: expect.stringContaining('250 ms'),
    });
    expect(await db.run()).toEqual({ passed: false, detail: 'Observation is stale.' });
    expect(source.database).toHaveBeenCalledTimes(1);
  });
  it.each([
    'missing',
    'disabled',
    'unavailable',
    'stale',
  ] as const)('does not report %s as healthy', async (status) => {
    const check = new RuntimeDiagnosticsReadinessCheck('runtime.node', 'Runtime', () => ({
      status,
      sampledAt: null,
      ageMs: null,
      value: null,
    }));
    expect((await check.run()).passed).toBe(false);
  });
  it('serves only GET /metrics on the separate listener', async () => {
    const source = readers();
    const server = createRuntimeMetricsServer(source);
    const handler = server.listeners('request')[0] as RequestListener;
    const bound = onLoopback(handler);
    expect((await request(bound).get('/metrics')).text).toContain('rogo_runtime_rss_bytes 100');
    expect((await request(bound).get('/health')).status).toBe(404);
    expect((await request(bound).post('/metrics')).status).toBe(404);
    expect(source.runtime).toHaveBeenCalledTimes(1);
  });
  it('answers a broken snapshot reader without failing the application process', async () => {
    const source = readers();
    source.runtime.mockImplementation(() => {
      throw new Error('private diagnostics failure');
    });
    const onError = vi.fn();
    const server = createRuntimeMetricsServer(source, onError);
    const bound = onLoopback(server.listeners('request')[0] as RequestListener);
    const response = await request(bound).get('/metrics');
    expect(response.status).toBe(503);
    expect(response.text).toBe('Runtime metrics unavailable');
    expect(onError).toHaveBeenCalledOnce();
    expect(response.text).not.toContain('private');
  });

  it('compose confines API metrics to its network and Prometheus uses that identity', () => {
    const base = readFileSync('../../docker-compose.yml', 'utf8');
    const api = base.slice(base.indexOf('\n  api:'), base.indexOf('\n  worker:'));
    expect(api).not.toMatch(/4502:4502/);
    expect(base).toContain('API_METRICS_PORT: "4502"');
    const prometheus = readFileSync('../../docker/prometheus/prometheus.yml', 'utf8');
    expect(prometheus).toContain("targets: ['api:4502']");
    expect(prometheus).toContain("targets: ['worker:4501']");
    expect(prometheus).toContain("files: ['/etc/prometheus/targets/*.yml']");
    const overlay = readFileSync('../../docker-compose.develop-logs.yml', 'utf8');
    const attached = readFileSync('../../docker/prometheus/develop-targets.yml', 'utf8');
    expect(overlay).toContain('develop-targets.yml:/etc/prometheus/targets/develop.yml:ro');
    expect(attached).toContain("targets: ['api-develop:4502']");
    expect(attached).toContain("targets: ['worker-develop:4501']");
  });
});
