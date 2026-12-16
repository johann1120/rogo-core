import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { PrismaApprovalRequests } from '../../../src/platform/infrastructure/data/prisma/PrismaApprovalRequests.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';

it('persists every Product approval subject and deduplicates the same pending call', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const ids: string[] = [];
  const store = new PrismaApprovalRequests(db, new FakeSweepLeases());
  try {
    for (const kind of ['product', 'project', 'feature', 'idea'] as const) {
      const id = randomUUID();
      ids.push(id);
      const at = new Date();
      const input = {
        id,
        subject: { kind, id: randomUUID() },
        tool: 'feature_delete',
        args: {},
        facts: {},
        reason: 'Contract approval',
        requestedBy: 'ada',
        requestedBySub: 'ada',
        dedupeKey: randomUUID().replaceAll('-', ''),
        expiresAt: new Date(at.getTime() + 60_000),
        at,
      };
      const first = await store.createOrFindPending(input);
      expect(first.created).toBe(true);
      expect(first.request.subject).toEqual(input.subject);
      const second = await store.createOrFindPending({ ...input, id: randomUUID() });
      expect(second.created).toBe(false);
      expect(second.request.id).toBe(id);
    }
  } finally {
    await db.agentActionRequest.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});
