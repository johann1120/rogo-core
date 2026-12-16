// One-shot verification script — confirms the seed produced the expected
// shape end-to-end via the Prisma client (not raw SQL).
//
//   pnpm --filter @rogo/api exec tsx prisma/verify.ts

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';
import { computeAgentName } from '../src/agent-execution/core/domain/agent-name.js';
import { buildDefaultDefinition } from '../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

loadEnv({ path: '../../.env' });

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL not set');

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl }),
});

const log = console;

async function main(): Promise<void> {
  log.info('=== nested tree (Client → Customer → Product → Project → Repository) ===');
  const tree = await prisma.client.findFirst({
    include: {
      customers: {
        include: {
          products: {
            include: {
              projects: {
                include: { repositories: true },
              },
            },
          },
        },
      },
    },
  });
  if (!tree) throw new Error('No client found');
  log.info(JSON.stringify(tree, null, 2));

  log.info('\n=== one activity (with context_requirements JSONB) ===');
  const dev = await prisma.activity.findUnique({ where: { activityType: 'developer' } });
  log.info(JSON.stringify(dev, null, 2));

  log.info('\n=== cr workflow definition (code: core/pipeline/step-tables.ts) ===');
  const crDef = buildDefaultDefinition('cr');
  log.info(`name: ${crDef.name}`);
  log.info(`steps: ${String(crDef.steps.length)}`);
  for (const s of crDef.steps) {
    log.info(
      `  [${String(s.stepIndex)}] kind=${s.kind} activity=${s.activityType ?? '-'} config=${JSON.stringify(s.config)}`,
    );
  }

  log.info('\n=== Null agent + its global assignments ===');
  const nullAgent = await prisma.agent.findFirst({
    where: { type: 'null' },
    include: { activityAgents: true },
  });
  if (!nullAgent) throw new Error('Null agent missing');
  log.info(`agent: ${computeAgentName(nullAgent)} (${nullAgent.type})`);
  log.info(`global assignments: ${String(nullAgent.activityAgents.length)}`);
  const nonGlobal = nullAgent.activityAgents.filter((aa) => aa.scopeLevel !== 'global');
  log.info(`non-global assignments: ${String(nonGlobal.length)} (expected 0)`);

  log.info('\n✓ all queries succeeded');
}

try {
  await main();
} catch (error: unknown) {
  log.error(error);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
