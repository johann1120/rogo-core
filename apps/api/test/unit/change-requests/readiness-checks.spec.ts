import type { PrismaClient } from '@prisma/client';
import type { Connection } from '@temporalio/client';
import { describe, expect, it } from 'vitest';

import {
  migrationNamesOnDisk,
  PrismaPendingMigrationsCheck,
} from '../../../src/platform/infrastructure/data/prisma/PrismaPendingMigrationsCheck.js';
import { TemporalWorkerQueueCheck } from '../../../src/platform/infrastructure/temporal/TemporalWorkerQueueCheck.js';

interface MigrationRow {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

function prismaWith(rows: MigrationRow[]): PrismaClient {
  return { $queryRawUnsafe: () => Promise.resolve(rows) } as unknown as PrismaClient;
}

function applied(name: string): MigrationRow {
  return { migration_name: name, finished_at: new Date(), rolled_back_at: null };
}

describe('migrationNamesOnDisk', () => {
  // Walks up from the adapter's own location, so it works both from `src/` in a
  // checkout and from `dist/` in the image.
  it('finds this repo’s migration folders', () => {
    const names = migrationNamesOnDisk();
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => /^\d{14}_/.test(name))).toBe(true);
  });

  it('says where it looked when there is no prisma/migrations above it', () => {
    expect(() => migrationNamesOnDisk('/nonexistent/deep/place/file.js')).toThrow(
      /no 'prisma\/migrations' above/,
    );
  });
});

describe('PrismaPendingMigrationsCheck', () => {
  it('is non-blocking — a half-applied schema reports, it does not refuse work', () => {
    expect(new PrismaPendingMigrationsCheck(prismaWith([])).blocking).toBe(false);
  });

  it('passes when every folder on disk has a finished row', async () => {
    const check = new PrismaPendingMigrationsCheck(
      prismaWith(migrationNamesOnDisk().map((name) => applied(name))),
    );
    expect(await check.run()).toEqual({ passed: true });
  });

  it('names the migrations that were never applied', async () => {
    const [, ...rest] = migrationNamesOnDisk();
    const first = migrationNamesOnDisk()[0];
    const check = new PrismaPendingMigrationsCheck(prismaWith(rest.map((name) => applied(name))));

    const outcome = await check.run();

    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('1 pending');
    expect(outcome.detail).toContain(first);
  });

  it('names a migration that started and never finished', async () => {
    const names = migrationNamesOnDisk();
    const rows = names.map((name) => applied(name));
    const half = { ...rows[0], finished_at: null } as MigrationRow;
    const check = new PrismaPendingMigrationsCheck(prismaWith([half, ...rows.slice(1)]));

    const outcome = await check.run();

    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('unfinished');
  });
});

function connectionWithPollers(count: number): Connection {
  return {
    workflowService: {
      describeTaskQueue: () =>
        Promise.resolve({ pollers: Array.from({ length: count }, () => ({})) }),
    },
  } as unknown as Connection;
}

describe('TemporalWorkerQueueCheck', () => {
  it('passes while something is polling the queue', async () => {
    const check = new TemporalWorkerQueueCheck(connectionWithPollers(1), 'default', 'rogo-v7');
    expect(await check.run()).toEqual({ passed: true });
  });

  // An api and a worker on different WORKFLOW_VERSIONs is a system that accepts
  // every change request and runs none of them.
  it('names the queue nobody is polling', async () => {
    const check = new TemporalWorkerQueueCheck(connectionWithPollers(0), 'default', 'rogo-v7');

    const outcome = await check.run();

    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('rogo-v7');
  });

  it('is non-blocking — a restarting worker must not refuse work', () => {
    expect(
      new TemporalWorkerQueueCheck(connectionWithPollers(0), 'default', 'rogo-v7').blocking,
    ).toBe(false);
  });
});
