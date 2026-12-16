// Audits every final run record again under a check set (_plans/cr-retro/run-audit-service.md,
// 3.5), marking the audits it writes `rebuild` so the alerts leave them out. A record that already
// has its audit under the set is skipped: the checks are pure and versioned, so the same set gives
// the same audit. Run after a new set version (`audit@2`) to fill it in at once instead of at the
// sweeper's 20 records a pass. Walks the final records in seal order, 100 at a time.
//
//   pnpm run-audit:rebuild                                 # develop (scripts/cr-exec.sh)
//   ROGO_CR_ENV=local pnpm run-audit:rebuild -- --since 2026-10-01 --set audit@1
//   docker compose exec api pnpm --filter @rogo/api run-audit:rebuild -- --set audit@1

import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';
import type { FinalRecordsCursor } from '../src/run-insights/core/run-analysis/domain/scope.js';
import { getRunAnalysisService } from '../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { CURRENT_AUDIT_SET } from '../src/run-insights/core/run-audit/check-sets.js';
import {
  auditSetOf,
  getRunAuditService,
} from '../src/run-insights/core/run-audit/RunAuditService.js';

const BATCH = 100;

function parse(): { since: Date; set: string } {
  const { values } = parseArgs({
    options: { since: { type: 'string' }, set: { type: 'string' } },
    allowPositionals: true,
  });
  const since = values.since === undefined ? new Date(0) : new Date(values.since);
  if (Number.isNaN(since.getTime())) {
    console.error('Usage: run-audit-rebuild.ts -- [--since <date>] [--set audit@N]');
    process.exit(2);
  }
  const set = values.set ?? CURRENT_AUDIT_SET;
  auditSetOf(set);
  return { since, set };
}

interface Counts {
  records: number;
  audited: number;
  skipped: number;
  failed: number;
}

async function rebuild(args: { since: Date; set: string }): Promise<Counts> {
  const analysis = getRunAnalysisService();
  const audits = getRunAuditService();
  const counts: Counts = { records: 0, audited: 0, skipped: 0, failed: 0 };
  let cursor: FinalRecordsCursor | null = { since: args.since };
  while (cursor !== null) {
    const page = await analysis.finalRecordsSince(cursor, BATCH);
    for (const record of page.records) {
      counts.records += 1;
      try {
        const audit = await audits.auditRecord(record.recordId, args.set, { rebuild: true });
        if (audit === null) counts.skipped += 1;
        else counts.audited += 1;
      } catch (error) {
        counts.failed += 1;
        console.error(`record ${record.recordId}: ${errorMessage(error)}`);
      }
    }
    cursor = page.next;
  }
  return counts;
}

async function close(handles: InfrastructureHandles): Promise<void> {
  const steps: (() => Promise<void>)[] = [
    () => handles.stopEventDelivery(),
    () => handles.database.close(),
    () => {
      handles.redisClient.disconnect();
      return Promise.resolve();
    },
    () => handles.temporalConnection.close(),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch {
      // ignore shutdown errors — surface the original failure
    }
  }
}

async function main(): Promise<void> {
  const args = parse();
  let handles: InfrastructureHandles | undefined;
  try {
    handles = await wireInfrastructurePorts();
    const counts = await rebuild(args);
    console.log(JSON.stringify({ set: args.set, since: args.since.toISOString(), ...counts }));
    if (counts.failed > 0) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (handles) await close(handles);
  }
}

await main();
// The wiring leaves timers and servers open (the session tool host); the work is done.
process.exit(process.exitCode ?? 0);
