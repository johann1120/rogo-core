// One-off import of the verifier disputes kept as JSON lines before the CR store held them
// (one-cr-store 7.4): every `$DATA_DIR/review-bench/disputes/<YYYY-MM-DD>.jsonl` line recorded
// through the CR store (`CrStoreClaimDisputes`, once per ask — a second run imports nothing new).
// The files are left in place.
//
//   pnpm --filter @rogo/api exec tsx scripts/import-claim-disputes.ts     # inside the api container

/* eslint-disable security/detect-non-literal-fs-filename -- under DATA_DIR, a fixed folder */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { CrStoreClaimDisputes } from '../src/change-requests/core/human-loop/asks/cr-store-claim-disputes.js';
import type { ClaimDispute } from '../src/change-requests/core/ports/ClaimDisputes.port.js';
import { PrismaCrStore } from '../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { PrismaBlobStore } from '../src/shared/infrastructure/data/prisma/PrismaBlobStore.js';

async function main(): Promise<number> {
  const url = process.env['DATABASE_URL'];
  const dataDir = process.env['DATA_DIR'];
  if (url === undefined || dataDir === undefined) {
    console.error('import-claim-disputes: DATABASE_URL and DATA_DIR must be set');
    return 2;
  }
  const dir = path.join(dataDir, 'review-bench', 'disputes');
  const names = await readdir(dir).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  const files = names.filter((name) => name.endsWith('.jsonl'));
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const store = new PrismaCrStore(prisma, {
      records: () => new PrismaActivityRecordRepository(prisma),
      blobs: new PrismaBlobStore(prisma),
    });
    const disputes = new CrStoreClaimDisputes(() => store, console);
    let seen = 0;
    for (const file of files.toSorted((a, b) => a.localeCompare(b))) {
      const text = await readFile(path.join(dir, file), 'utf8');
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        await disputes.record(JSON.parse(line) as ClaimDispute);
        seen += 1;
      }
    }
    console.log(
      `import-claim-disputes: ${String(seen)} line(s) from ${String(files.length)} file(s)`,
    );
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

process.exitCode = await main();
