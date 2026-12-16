// G4 — prod behavioural-drift report. Reads agent runs from the DB, builds a
// baseline per (activityType, agentId, promptHash, model) from the older window,
// and flags recent runs whose metrics deviate by >= N σ — attributing drift to
// the exact prompt/model revision (the G2 join keys). Ops tooling, not a gate:
//   DATABASE_URL=… pnpm --filter @rogo/api agent:drift [--hours=24] [--sigma=3]
//
// Reads DATABASE_URL directly (no ../src/env.js — avoids full-server boot
// validation), mirroring the other standalone scripts.

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  type AgentRunRecord,
  computeBaselines,
  detectDrift,
} from '../src/agent-execution/infrastructure/agents/eval/drift-monitor.js';

function arg(name: string, fallback: number): number {
  const raw = process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const n = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

interface SessionRow {
  promptHash: string | null;
  configHash: string | null;
  model: string | null;
  tokensInput: number;
  tokensOutput: number;
  apiCostUsd: unknown;
  startedAt: Date;
  activityRecord: { activityType: string; agentId: string | null };
  _count: { turns: number };
}

function toRecord(s: SessionRow): AgentRunRecord {
  return {
    activityType: s.activityRecord.activityType,
    agentId: s.activityRecord.agentId ?? 'unknown',
    promptHash: s.promptHash ?? 'none',
    model: s.model ?? 'unknown',
    metrics: {
      tokensInput: s.tokensInput,
      tokensOutput: s.tokensOutput,
      numTurns: s._count.turns,
      costUsd: Number(s.apiCostUsd),
    },
  };
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) {
    console.error('agent:drift requires DATABASE_URL.');
    process.exit(1);
  }
  const hours = arg('hours', 24);
  const sigma = arg('sigma', 3);
  const cutoff = new Date(Date.now() - hours * 3_600_000);

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const rows = (await prisma.agentSession.findMany({
      // A baseline is per activity type, so a run with no activity — a
      // feature's, made outside any change request — has none to drift from.
      where: { promptHash: { not: null }, activityRecordId: { not: null } },
      include: {
        activityRecord: { select: { activityType: true, agentId: true } },
        _count: { select: { turns: true } },
      },
      orderBy: { startedAt: 'asc' },
    })) as unknown as SessionRow[];

    const baselineRows = rows.filter((r) => r.startedAt < cutoff).map((r) => toRecord(r));
    const recentRows = rows.filter((r) => r.startedAt >= cutoff).map((r) => toRecord(r));
    const baselines = computeBaselines(baselineRows);

    let flagged = 0;
    for (const r of recentRows) {
      const key = `${r.activityType}|${r.agentId}|${r.promptHash}|${r.model}`;
      const baseline = baselines.get(key);
      if (!baseline || baseline.n < 3) continue; // need a baseline to compare against
      const findings = detectDrift(baseline, r.metrics, sigma);
      if (findings.length > 0) {
        flagged += 1;
        console.log(
          `DRIFT ${key} (n=${String(baseline.n)}): ${findings
            .map(
              (f) =>
                `${f.metric} ${String(f.observed)} vs μ${f.mean.toFixed(1)} (${f.sigma.toFixed(1)}σ)`,
            )
            .join(', ')}`,
        );
      }
    }
    console.log(
      `\nChecked ${String(recentRows.length)} recent runs against ${String(baselines.size)} baselines (last ${String(hours)}h, ${String(sigma)}σ) — ${String(flagged)} flagged.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

try {
  await main();
} catch (error) {
  console.error(errorMessage(error));
  process.exit(1);
}
