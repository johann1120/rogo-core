import { describe, expect, it, vi } from 'vitest';
import {
  PostgresRuntimeDiagnosticsSource,
  type RuntimeDatabaseDiagnosticsReader,
} from './PostgresRuntimeDiagnosticsSource.js';

describe('Postgres runtime diagnostic source', () => {
  it('uses diagnostics only, scoped to exact process identity; returns bounded aggregates without SQL text', async () => {
    const query = vi.fn(() =>
      Promise.resolve([
        {
          count: '2',
          idle_count: '1',
          oldest_ms: '55.4',
          oldest_idle_ms: '50',
          details: [{ pid: 123, state: 'idle in transaction', ageMs: 50, queryId: null }],
        },
      ]),
    );
    const pool = {
      applicationName: 'worker/123/boot/application',
      max: 17,
      total: 17,
      idle: 0,
      waiting: 3,
    };
    const runtime = {
      applicationState: () => pool,
      diagnosticsState: () => ({ ...pool, applicationName: 'worker/123/boot/diagnostics', max: 1 }),
      queryDiagnostics: query,
    } as unknown as RuntimeDatabaseDiagnosticsReader;
    const sample = await new PostgresRuntimeDiagnosticsSource(runtime).sample();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining('application_name = $1'),
      [pool.applicationName],
    ]);
    expect(sample.transactions).toEqual({
      count: 2,
      idleCount: 1,
      oldestMs: 55.4,
      oldestIdleMs: 50,
      details: [{ pid: 123, state: 'idle in transaction', ageMs: 50, queryId: null }],
    });
    expect(sample.applicationPool.max).toBe(17);
    expect(JSON.stringify(sample)).not.toContain('SELECT');
  });
  it('does not interpret missing or malformed observations as healthy emptiness', async () => {
    const pool = { applicationName: 'api/application', max: 10, total: 0, idle: 0, waiting: 0 };
    const query = vi
      .fn()
      .mockResolvedValue([
        { count: 'NaN', idle_count: '0', oldest_ms: null, oldest_idle_ms: null },
      ]);
    const runtime: RuntimeDatabaseDiagnosticsReader = {
      applicationState: () => pool,
      diagnosticsState: () => pool,
      queryDiagnostics: query,
    };

    await expect(new PostgresRuntimeDiagnosticsSource(runtime).sample()).rejects.toThrow('Invalid');
    query.mockResolvedValue([]);
    await expect(new PostgresRuntimeDiagnosticsSource(runtime).sample()).rejects.toThrow(
      'no aggregate',
    );
  });
});
