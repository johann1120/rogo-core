// The review bench's disputes (one-cr-store 7.4; verified-review-cycle 3.4): every verifier dispute
// a doer asked the person about, read from the CR store (`ICrStore.index.disputes()`) — the claim
// with the doer's counter-evidence and the verifier's standing verdict with its evidence — written as
// bench entries to `<out>/disputes/<YYYY-MM-DD>.json`. Run inside the api container
// (`pnpm review:bench -- --disputes`), where `DATABASE_URL` reaches the database.

/* eslint-disable security/detect-non-literal-fs-filename -- the report folder is the caller's */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaCrStore } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { PrismaBlobStore } from '../../src/shared/infrastructure/data/prisma/PrismaBlobStore.js';

export async function disputesMain(args: { readonly out: string | null }): Promise<number> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') {
    console.error('review-bench: --disputes reads the CR store: DATABASE_URL is not set');
    return 2;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const store = new PrismaCrStore(prisma, {
      records: () => new PrismaActivityRecordRepository(prisma),
      blobs: new PrismaBlobStore(prisma),
    });
    const listed = await store.index.disputes();
    const entries = listed.map(({ crId, dispute }) => ({
      changeRequestId: crId,
      ...dispute,
    }));
    const out = path.join(args.out ?? path.join(process.cwd(), '.review-bench'), 'disputes');
    await mkdir(out, { recursive: true });
    const file = path.join(out, `${new Date().toISOString().slice(0, 10)}.json`);
    await writeFile(file, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
    console.log(`review-bench: ${String(entries.length)} dispute(s) → ${file}`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}
