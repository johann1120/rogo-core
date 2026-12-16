// The IPlanMonths contract against the published `run_insights.v_plan_month` on the e2e database
// (tokens-and-cost-everywhere 6.3), the twin of PlanMonths.fake.spec.ts — so the view's SQL and
// `sessionCostOf` (which the fake adds up through) answer the same. Each session is opened and
// stamped through `PrismaSessionTracker` (6.1: the column, the active-only stamp), then given its
// spend; then the view is also read as `grafana_rogo_ro`, which may read it and not the tables
// behind it (`rule.grafana-reads-run-audit-only`).
//
// Not in the kept smoke set: run alone on the e2e stack (`pnpm --filter @rogo/api exec vitest run
// --project e2e test/e2e/models/plan-month.contract.e2e.spec.ts`). Its plans are subscriptions of
// its own (fresh keys, no foreign key), its sessions a feature owner of its own; both removed after.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { grafanaExplainSql, REPO_ROOT } from '../../../scripts/schema-refs.js';
import { PrismaSessionTracker } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaSessionTracker.js';
import { PrismaPlanMonths } from '../../../src/models/infrastructure/data/prisma/PrismaPlanMonths.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { describePlanMonthsContract } from '../../port-contracts/PlanMonths.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';

const OWNER_FEATURE = 'port-contract-plan';

// A provisioned panel's raw SQL from the runs dashboard.
function runsPanelSql(title: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the provisioned dashboard
  const dashboard = JSON.parse(readFileSync(path.join(REPO_ROOT, RUNS), 'utf8')) as {
    panels: { title: string; targets?: { rawSql?: string }[] }[];
  };
  const sql = dashboard.panels.find((p) => p.title === title)?.targets?.[0]?.rawSql;
  if (sql === undefined) throw new Error(`${RUNS}: no panel "${title}"`);
  return sql;
}

const RUNS = 'docker/grafana/provisioning/dashboards/runs.json';

async function openRuntime(name: string): Promise<DatabaseRuntime> {
  const runtime = new DatabaseRuntime({ connectionString, processName: name });
  await runtime.start();
  return runtime;
}

describePlanMonthsContract('PrismaPlanMonths (run_insights.v_plan_month)', async () => {
  const runtime = await openRuntime('plan-month-contract');
  const { prisma } = runtime;
  const tracker = new PrismaSessionTracker(prisma);
  const tag = randomUUID().slice(0, 8);
  const plans = [`pm-a-${tag}`, `pm-b-${tag}`] as const;
  for (const harness of plans) await prisma.subscription.create({ data: { harness } });
  const agent = await prisma.agent.findFirstOrThrow({ select: { id: true } });
  const owners: string[] = [];

  return {
    port: new PrismaPlanMonths(prisma),
    plans,
    seedSession: async (session) => {
      const ownerId = randomUUID();
      const customerId = randomUUID();
      owners.push(ownerId);
      const owner = { kind: 'feature' as const, feature: OWNER_FEATURE, id: ownerId, customerId };
      const { id } = await tracker.startSession({
        agentId: agent.id,
        owner,
        authMode: session.subscriptionId === null ? null : 'subscription',
        startedAt: session.startedAt,
      });
      // The gate's stamp, on the open row (6.1).
      if (session.subscriptionId !== null) {
        expect(await tracker.stampSubscription(id, session.subscriptionId)).toBe(true);
      }
      await prisma.agentSession.update({
        where: { id },
        data: {
          status: session.status ?? 'success',
          model: session.model,
          apiCostUsd: session.apiCostUsd === null ? null : new Prisma.Decimal(session.apiCostUsd),
          tokensInput: session.tokensInput,
          tokensOutput: session.tokensOutput,
          tokensCachedInput: session.tokensCachedInput,
          endedAt: session.status === 'active' ? null : session.startedAt,
        },
      });
      let index = 0;
      for (const r of session.requests ?? []) {
        index += 1;
        await prisma.modelRequest.create({
          data: {
            agentSessionId: id,
            ownerFeature: OWNER_FEATURE,
            ownerId,
            customerId,
            requestIndex: index,
            promptIndex: 1,
            tokensCachedInput: r.tokensCachedInput,
            costUsd: r.costUsd === null ? null : new Prisma.Decimal(r.costUsd),
            costSource: r.costUsd === null ? null : 'estimated',
          },
        });
      }
    },
    setPrice: async (subscriptionId, usd) => {
      await prisma.subscription.update({
        where: { harness: subscriptionId },
        data: { planPriceUsdMonthly: usd === null ? null : new Prisma.Decimal(usd) },
      });
    },
    reset: async () => {
      await prisma.agentSession.deleteMany({
        where: { ownerFeature: OWNER_FEATURE, ownerId: { in: owners } },
      });
      owners.length = 0;
      await prisma.subscription.updateMany({
        where: { harness: { in: [...plans] } },
        data: { planPriceUsdMonthly: null },
      });
    },
    teardown: async () => {
      try {
        await prisma.agentSession.deleteMany({ where: { ownerFeature: OWNER_FEATURE } });
        await prisma.subscription.deleteMany({ where: { harness: { in: [...plans] } } });
      } finally {
        await runtime.close();
      }
    },
  };
});

describe('run_insights.v_plan_month as grafana_rogo_ro', () => {
  it('reads the view, never the tables behind it', async () => {
    const runtime = await openRuntime('plan-month-grafana');
    const { prisma } = runtime;
    try {
      const as = (sql: string) =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET LOCAL ROLE grafana_rogo_ro');
          return tx.$queryRawUnsafe<unknown[]>(sql);
        });
      await expect(as('SELECT * FROM run_insights.v_plan_month LIMIT 1')).resolves.toBeInstanceOf(
        Array,
      );
      // The runs dashboard's two plan panels, macros rewritten as the catalog check rewrites them.
      for (const title of ['Plan value', '$ per 1M tokens by model']) {
        await expect(as(grafanaExplainSql(runsPanelSql(title)))).resolves.toBeInstanceOf(Array);
      }
      for (const table of [
        'models.subscriptions',
        'agent_execution.agent_sessions',
        'agent_execution.model_requests',
      ]) {
        await expect(as(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(/permission denied/);
      }
    } finally {
      await runtime.close();
    }
  });
});
