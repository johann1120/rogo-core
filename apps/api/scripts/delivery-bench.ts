// delivery:bench — does every level record read, and does it hand off what was saved?
// (_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md, step 0.5)
//
//   pnpm delivery:bench [--cr <cr-number|cr-id>]
//   ROGO_CR_ENV=copy pnpm delivery:bench      # on the copy of prod (`pnpm copy:from prod`)
//
// No model and no writes. For every change request (or the one `--cr` names; a bare number that
// several repositories share benches each), every level `LEVELS` declares — its doer's and its
// reviewers' records — is judged by `delivery-bench/judge.ts`: each record reads through today's
// readers, and the reviewer's read path over the saved upstream ids gives the records that were
// saved. One line per change request and level, `ok` or `refused <reason>`; exit 1 on any refusal.
//
// Runs inside an api container through `scripts/cr-exec.sh`, like cr:timing, and reads
// DATABASE_URL directly rather than booting the server's env validation.

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { registerActivityContracts } from '../src/change-requests/core/activities/index.js';
import type { DefinitionSnapshot } from '../src/change-requests/core/domain/definition-snapshot.js';
import { progressOfIn } from '../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { currentRunOf } from '../src/change-requests/infrastructure/data/prisma/PrismaCrStoreRunScope.js';
import { type BenchCr, judgeCr, renderLine, renderSummary } from './delivery-bench/judge.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function crTarget(args: readonly string[]): string | null | undefined {
  const flag = args.indexOf('--cr');
  if (flag === -1) return null;
  const value = args[flag + 1];
  return value === undefined || value === '' || value.startsWith('--') ? undefined : value;
}

// Every change request; one by id; or each that has the number (numbers are per repository).
function whereOf(target: string | null): { id?: string; crNumber?: number } {
  if (target === null) return {};
  if (UUID.test(target)) return { id: target };
  if (/^\d+$/.test(target)) return { crNumber: Number.parseInt(target, 10) };
  throw new Error(`--cr takes a CR number or id, not "${target}"`);
}

async function loadCrs(prisma: PrismaClient, target: string | null): Promise<BenchCr[]> {
  const where = whereOf(target);
  const rows = await prisma.changeRequest.findMany({
    where,
    orderBy: [{ crNumber: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      crNumber: true,
      definitionSnapshot: true,
      definitionHash: true,
      repository: { select: { name: true } },
    },
  });
  if (rows.length === 0) throw new Error(`no change request ${target ?? ''}`.trim());
  const shared = new Map<number, number>();
  for (const row of rows) shared.set(row.crNumber, (shared.get(row.crNumber) ?? 0) + 1);
  const records = new PrismaActivityRecordRepository(prisma);
  return Promise.all(
    rows.map(async (row): Promise<BenchCr> => {
      const name = `CR-${String(row.crNumber)}`;
      // Its progress, from its CR store document (one-cr-store 8.6).
      const progress = await progressOfIn(prisma, [row.id]);
      const state = progress.get(row.id)?.progress.state;
      const steps = state === undefined ? null : (state.steps as Record<string, unknown>);
      // Its current run and whether it had any, from its CR store document (one-cr-store 6.1).
      const runs = await currentRunOf(prisma, row.id);
      return {
        label: (shared.get(row.crNumber) ?? 0) > 1 ? `${name} (${row.repository.name})` : name,
        id: row.id,
        // Written by recordDefinition from typed rows; read back as-is (PrismaChangeRequestService).
        definition:
          row.definitionSnapshot == null || row.definitionHash == null
            ? null
            : {
                ...(row.definitionSnapshot as unknown as DefinitionSnapshot),
                hash: row.definitionHash,
              },
        currentRunId: runs.currentRunId,
        hasRuns: runs.hasRuns,
        steps,
        records: await records.listForChangeRequest(row.id),
      };
    }),
  );
}

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const target = crTarget(args);
if (target === undefined) {
  console.error('usage: pnpm delivery:bench [--cr <cr-number|cr-id>]');
  process.exit(2);
}
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
});
try {
  registerActivityContracts();
  const crs = await loadCrs(prisma, target);
  const lines = crs.flatMap((cr) => judgeCr(cr));
  for (const line of lines) console.log(renderLine(line));
  console.log(renderSummary(lines));
  if (lines.some((line) => line.verdict === 'refused')) process.exitCode = 1;
} catch (error) {
  console.error(`delivery-bench: ${errorMessage(error)}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
