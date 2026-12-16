// cr:timing — where a change request's wall clock and its tokens actually went.
//
//   pnpm cr:timing <cr-number|cr-id>
//   pnpm cr:timing --intake <intake-id>   # change request intake's run alone
//
// A CR made by change request intake is followed by that intake's section
// (`core/timing/intake-timing.ts`): its sessions, requests and cost, outside
// the CR's totals, because one intake can make several CRs (stage 2, chunk 4g).
//
// The report itself — what every column and block means, and how each number
// is made — lives in `src/change-requests/core/timing/`, shared with the change
// request agent interface's `cr_timing` tool; the reads are `PrismaCrTiming`'s.
// This file is the CLI, and re-exports the report's helpers for the scripts and
// specs that import them from here.
//
// Reads DATABASE_URL directly rather than booting the server's env validation,
// like the other standalone scripts (cr-capsule, repro-cr).

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { renderIntakeTiming } from '../src/change-requests/core/timing/intake-timing.js';
import type { TimingReport } from '../src/change-requests/core/timing/timing-report.js';
import { renderCrTiming } from '../src/change-requests/core/timing/view.js';
import { PrismaCrTiming } from '../src/change-requests/infrastructure/data/prisma/PrismaCrTiming.js';

export * from '../src/change-requests/core/timing/timing-report.js';

/**
 * Build the timing report for one CR. Throws when there is no such CR.
 *
 * Takes a client so a caller already holding one (cr-test) does not open a
 * second connection to the same database mid-run.
 */
export async function timingReport(prisma: PrismaClient, crId: string): Promise<TimingReport> {
  const report = await new PrismaCrTiming(prisma).report(crId);
  if (report === null) throw new Error(`no change request ${crId}`);
  return report;
}

/** `<n>` (a CR number) or a uuid — the operator types whichever they have. */
export async function resolveCrId(prisma: PrismaClient, target: string): Promise<string> {
  if (/^\d+$/.test(target)) {
    const match = await new PrismaCrTiming(prisma).findByNumber(Number.parseInt(target, 10));
    if (match.kind === 'none') throw new Error(`no change request with crNumber ${target}`);
    if (match.kind === 'many') {
      // CR numbers are per-repository, so a bare number can be ambiguous across
      // repos. Say so rather than silently timing the wrong CR.
      throw new Error(
        `crNumber ${target} matches ${String(match.count)} change requests across repositories — pass the CR id instead`,
      );
    }
    return match.changeRequestId;
  }
  return target;
}

// ── CLI ────────────────────────────────────────────────────────────────────

// `import.meta.url` guard: the module is also imported by cr-test.ts, which
// must not trigger the CLI.
const invokedDirectly = process.argv[1]?.endsWith('cr-timing.ts') === true;

if (invokedDirectly) {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const intakeFlag = args.indexOf('--intake');
  const target = intakeFlag === -1 ? args[0] : args[intakeFlag + 1];
  if (target === undefined || target === '') {
    console.error('usage: pnpm cr:timing <cr-number|cr-id> | --intake <intake-id>');
    process.exit(2);
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  const timing = new PrismaCrTiming(prisma);
  try {
    if (intakeFlag === -1) {
      const crId = await resolveCrId(prisma, target);
      const view = await timing.view(crId);
      if (view === null) throw new Error(`no change request ${crId}`);
      console.log(renderCrTiming(view));
    } else {
      const intake = await timing.intake(target);
      if (intake === null) throw new Error(`no intake ${target}`);
      console.log(renderIntakeTiming(intake));
    }
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
