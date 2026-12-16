/* eslint-disable security/detect-non-literal-fs-filename -- literal repository source paths in composition proof. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { databaseTransactionsHarness } from '../../_helpers/database-transactions.js';
import { FakePgTransactionPool } from '../../_helpers/fake-pg-transactions.js';
import { databaseTransactionsContract } from '../../port-contracts/DatabaseTransactions.contract.js';

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

function fixture() {
  const pools: FakePgTransactionPool[] = [];
  const runtime = new DatabaseRuntime(
    { connectionString: 'postgresql://fake/fake', processName: 'test/api' },
    {
      pool: (config) => {
        const pool = new FakePgTransactionPool(config);
        pools.push(pool);
        return pool;
      },
    },
  );
  return { runtime, pools };
}

databaseTransactionsContract('DatabaseRuntime preserves fake-backed Prisma outcomes', () => {
  const { runtime } = fixture();
  return Promise.resolve(
    databaseTransactionsHarness(runtime.prisma, 'database_runtime_fb', () => runtime.close()),
  );
});

describe('database runtime ownership', () => {
  it('uses one external application pool recognized by Prisma and a distinct bounded diagnostics pool', async () => {
    const { runtime, pools } = fixture();
    const adapter = await runtime.adapterFactory.connect();
    expect(adapter.underlyingDriver()).toBe(pools[0]);
    expect(runtime.applicationState()).toMatchObject({ max: 10, waiting: 0 });
    expect(runtime.diagnosticsState()).toMatchObject({ max: 1, waiting: 0 });
    expect(runtime.applicationState().applicationName).not.toBe(
      runtime.diagnosticsState().applicationName,
    );
    expect(pools[1]?.options).toMatchObject({
      max: 1,
      connectionTimeoutMillis: 1000,
      query_timeout: 1000,
      statement_timeout: 1000,
    });
    await adapter.dispose();
    expect(pools[0]?.ending).toBe(false);
    await runtime.close();
    expect(pools.every((pool) => pool.ending)).toBe(true);
  });

  it('starts and closes once, disposes Prisma before ending both pools, and refuses late starts/diagnostics', async () => {
    const { runtime, pools } = fixture();
    const disconnect = vi.spyOn(runtime.prisma, '$disconnect');
    const ends = pools.map((pool) => vi.spyOn(pool, 'end'));
    expect(runtime.start()).toBe(runtime.start());
    await runtime.start();
    const first = runtime.close();
    expect(runtime.drain()).toBe(first);
    await first;
    expect(disconnect).toHaveBeenCalledOnce();
    for (const end of ends) {
      expect(end).toHaveBeenCalledOnce();
      expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(
        end.mock.invocationCallOrder[0] ?? 0,
      );
    }
    await expect(runtime.start()).rejects.toThrow('closing');
    await expect(runtime.queryDiagnostics('SELECT 1')).rejects.toThrow('closing');
  });

  it('still closes both owned pools when Prisma disposal fails', async () => {
    const { runtime, pools } = fixture();
    vi.spyOn(runtime.prisma, '$disconnect').mockRejectedValue(new Error('disconnect failed'));
    await expect(runtime.close()).rejects.toThrow('disconnect failed');
    expect(pools.every((pool) => pool.ending)).toBe(true);
  });

  it('drains dependent diagnostics once before pools close, retaining cleanup failures', async () => {
    const pools: FakePgTransactionPool[] = [];
    const beforeClose = vi.fn(() => {
      throw new Error('diagnostics failed');
    });
    const runtime = new DatabaseRuntime(
      { connectionString: 'postgresql://fake/fake', processName: 'test', beforeClose },
      {
        pool: (config) => {
          const pool = new FakePgTransactionPool(config);
          pools.push(pool);
          return pool;
        },
      },
    );
    const ends = pools.map((pool) => vi.spyOn(pool, 'end'));
    const closing = runtime.close();
    expect(runtime.close()).toBe(closing);
    await expect(closing).rejects.toThrow('diagnostics failed');
    expect(beforeClose).toHaveBeenCalledOnce();
    for (const end of ends) {
      expect(end).toHaveBeenCalledOnce();
      expect(beforeClose.mock.invocationCallOrder[0]).toBeLessThan(
        end.mock.invocationCallOrder[0] ?? 0,
      );
    }
  });

  it.each([
    'api',
    'worker',
  ])('reports the configured application limit and independent diagnostics capacity in %s', async (role) => {
    const runtime = new DatabaseRuntime(
      {
        connectionString: 'postgresql://fake/fake',
        processName: `stack/${role}`,
        applicationPoolMax: 37,
      },
      {
        pool: (config) => new FakePgTransactionPool(config),
      },
    );
    expect(runtime.applicationState()).toMatchObject({ max: 37 });
    expect(runtime.diagnosticsState()).toMatchObject({ max: 1 });
    await runtime.close();
  });

  it('keeps process identities distinct even when names and pids coincide', async () => {
    const first = fixture();
    const second = fixture();
    expect(first.runtime.applicationState().applicationName).not.toBe(
      second.runtime.applicationState().applicationName,
    );
    await Promise.all([first.runtime.close(), second.runtime.close()]);
  });

  it('uses the shared runtime and its shutdown owner in both api and worker compositions', () => {
    const api = read('../../../src/index.ts');
    const worker = read('../../../src/worker.ts');
    const wiring = read('../../../src/infrastructure/wiring.ts');
    expect(api).toContain("wireSharedPorts('api')");
    expect(worker).toContain("wireSharedPorts('worker')");
    expect(api).toContain('handles.database.close()');
    expect(worker).toContain('shared.database.close()');
    expect(wiring).toContain('new DatabaseRuntime(');
    expect(wiring).not.toContain('new PrismaClient(');
    expect(wiring).toContain('applicationPoolMax: env.DATABASE_POOL_MAX');
    expect(wiring).not.toContain('new PrismaPg(');
  });
});
