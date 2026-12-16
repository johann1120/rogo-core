// One-off backfill: set `repository.clonePath` for repos created before the
// human-readable clone layout existed. Idempotent — only touches NULL rows.
//
//   docker compose exec api pnpm --filter @rogo/api exec tsx scripts/backfill-clone-paths.ts
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import { composeClonePath } from '../src/shared/core/domain/slug.js';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL not set');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

const repos = await prisma.repository.findMany({
  where: { clonePath: null },
  select: {
    id: true,
    name: true,
    project: {
      select: { product: { select: { name: true, customer: { select: { name: true } } } } },
    },
  },
});

for (const r of repos) {
  const clonePath = composeClonePath(
    r.project.product.customer.name,
    r.project.product.name,
    r.name,
  );
  await prisma.repository.update({ where: { id: r.id }, data: { clonePath } });
  console.log(`${r.name} -> ${clonePath}`);
}

console.log(`backfilled ${String(repos.length)} repo(s)`);
await prisma.$disconnect();
