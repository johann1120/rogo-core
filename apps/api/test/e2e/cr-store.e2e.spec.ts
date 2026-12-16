// The CR store's contract against Postgres on the e2e stack (_plans/one-cr-store.md, Phase 3): the
// same cases as the fake (`test/port-contracts/CrStore.contract.ts`) on `PrismaCrStore` and the
// real `change_requests.cr` / `cr_outbox` tables — rollback, generation and version conflicts,
// receipts, concurrent writes under Serializable — and the backfill's parity: every change request
// has its row, at the generation its state projection is at. Change requests are made through the
// api (`/api/dev/change-requests`), so their creation path makes the row.

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { PrismaCrStore } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { enqueueExportIn } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreOutbox.js';
import { PrismaCrCheckpointWrites } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreRecords.js';
import { PrismaBlobStore } from '../../src/shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { crStoreContract } from '../port-contracts/CrStore.contract.js';
import { dataDir, expectOk, http } from './_setup.js';

const DATABASE_URL =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo?schema=public';

async function postId(path: string, body: Record<string, unknown>): Promise<string> {
  return expectOk(await http<{ data: { id: string } }>('POST', path, body)).data.id;
}

// A throwaway client tree for the change requests the contract makes; deleted (cascading) after.
async function repositoryTree(): Promise<{ clientId: string; repositoryId: string }> {
  const ts = String(Date.now());
  const clientId = await postId('/api/clients', { name: `cr-store ${ts}` });
  const customerId = await postId('/api/customers', { clientId, name: `cr-store ${ts}` });
  const productId = await postId('/api/products', { customerId, name: `cr-store ${ts}` });
  const projectId = await postId('/api/projects', { productId, name: `cr-store ${ts}` });
  const repositoryId = await postId('/api/repositories', {
    projectId,
    name: `cr-store ${ts}`,
    repoUrl: `${dataDir()}/fixtures/rogo-e2e-fixture.git`,
    defaultBranch: 'develop',
  });
  return { clientId, repositoryId };
}

crStoreContract('postgres', async () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
  const tree = await repositoryTree();
  const made: string[] = [];
  return {
    store: new PrismaCrStore(prisma, {
      records: () => new PrismaActivityRecordRepository(prisma),
      blobs: new PrismaBlobStore(prisma),
    }),
    seed: async () => {
      const id = await postId('/api/dev/change-requests', {
        repositoryId: tree.repositoryId,
        title: `cr store contract ${String(made.length)}`,
        requirements: 'r',
      });
      made.push(id);
      return id;
    },
    events: async (crId) =>
      (
        await prisma.eventLog.findMany({
          where: {
            changeRequestId: crId,
            eventType: { in: ['cr.fact.changed', 'cr.state.changed'] },
          },
          orderBy: { seq: 'asc' },
          select: { eventId: true, id: true },
        })
      ).map((row) => row.eventId ?? row.id),
    // The applied changes; an export entry (9.1) takes no version.
    outbox: async (crId) =>
      (
        await prisma.crOutbox.findMany({
          where: { crId, version: { not: null } },
          orderBy: { version: 'asc' },
          select: { version: true, opId: true },
        })
      ).map((row) => ({ version: row.version ?? 0, opId: row.opId })),
    repositoryOf: async (crId) =>
      (await prisma.changeRequest.findUniqueOrThrow({ where: { id: crId } })).repositoryId,
    enqueueExport: (crId, entry) =>
      prisma.$transaction((tx) => enqueueExportIn(tx, crId, entry, new Date())),
    inTransaction: (run) => prisma.$transaction((tx) => run(tx)),
    stopColumns: async (crId) => {
      const row = await prisma.changeRequest.findUniqueOrThrow({
        where: { id: crId },
        select: { stopAfter: true, stoppedAt: true, releasedBy: true },
      });
      return row;
    },
    seedAttempt: async (crId) =>
      (
        await prisma.activityRecord.create({
          data: {
            changeRequestId: crId,
            activityType: 'solution_architect',
            status: 'success',
            attemptNumber: 1,
            maxAttempts: 1,
          },
          select: { id: true },
        })
      ).id,
    checkpoints: new PrismaCrCheckpointWrites(prisma),
    // Its row deleted directly: the trigger, not the CR service, removes its blobs.
    deleteCr: async (crId) => {
      await prisma.changeRequest.delete({ where: { id: crId } });
    },
    reset: () => Promise.resolve(),
    teardown: async () => {
      await http('DELETE', `/api/clients/${tree.clientId}`);
      await prisma.$disconnect();
    },
  };
});

describe('CR store — the backfill on Postgres', () => {
  it('every change request has its row, at its progress’s generation, with its customer', async () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
    try {
      const rows = await prisma.$queryRaw<
        { missing: bigint; drift: bigint; customerless: bigint }[]
      >`
        SELECT
          (SELECT count(*) FROM change_requests.change_requests c
             LEFT JOIN change_requests.cr d ON d.cr_id = c.id WHERE d.cr_id IS NULL) AS missing,
          (SELECT count(*) FROM change_requests.cr d
            WHERE d.doc ? 'progress'
              AND (d.doc -> 'progress' -> 'state' ->> 'generation')::int <> d.generation) AS drift,
          (SELECT count(*) FROM change_requests.cr d WHERE d.customer_id IS NULL) AS customerless`;
      expect(rows[0]).toEqual({ missing: 0n, drift: 0n, customerless: 0n });
    } finally {
      await prisma.$disconnect();
    }
  });
});
