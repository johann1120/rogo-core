// One-off for a database whose change requests were started BEFORE the
// definition snapshot existed (architecture-review Phase 6): writes the
// current code definitions + hash onto every started row that has none, so
// the snapshot read model and redo work for them. Rows started with a
// snapshot are left alone. Draft (unstarted) rows get theirs at /start.
//
//   docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec tsx scripts/backfill-definition-snapshot.ts

import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

import { hashDefinitions } from '../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

loadEnv({ path: '../../.env' });
const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL not set');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

try {
  const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  const hash = hashDefinitions(snapshot);
  const rows = await prisma.changeRequest.findMany({
    where: { status: { not: 'draft' }, definitionSnapshot: { equals: Prisma.DbNull } },
    select: { id: true, crNumber: true, status: true },
  });
  for (const row of rows) {
    await prisma.changeRequest.update({
      where: { id: row.id },
      data: {
        definitionSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        definitionHash: hash,
      },
    });
    console.log(`backfilled CR-${String(row.crNumber)} (${row.status}) ${row.id}`);
  }
  console.log(
    `backfill-definition-snapshot: ${String(rows.length)} row(s) written, hash ${hash.slice(0, 12)}…`,
  );
} finally {
  await prisma.$disconnect();
}
