// The retrospective store's contract against Prisma on the e2e database (the runner
// RunRetrospectiveStore.contract.ts names; the in-memory store runs it in `pnpm check`). Not in
// the kept smoke set: run alone on the e2e stack (`pnpm --filter @rogo/api exec vitest run
// --project e2e test/e2e/run-insights/run-retrospective-store.contract.e2e.spec.ts`).
//
// The live e2e api's reconciler would announce and start the retrospectives the contract makes,
// so the run holds the reconciler's lease throughout, and the contract's own lease case takes a
// key of its own.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, vi } from 'vitest';

import type { NewRetrospective } from '../../../src/run-insights/core/run-retrospectives/domain.js';
import { PrismaAnalysisStore } from '../../../src/run-insights/infrastructure/data/prisma/run-analysis/PrismaAnalysisStore.js';
import { PrismaFindingStore } from '../../../src/run-insights/infrastructure/data/prisma/run-analysis/PrismaFindingStore.js';
import { PrismaRunRetrospectiveStore } from '../../../src/run-insights/infrastructure/data/prisma/run-retrospectives/PrismaRunRetrospectiveStore.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { PrismaSweepCursors } from '../../../src/shared/infrastructure/data/prisma/PrismaSweepCursors.js';
import { PrismaSweepLeases } from '../../../src/shared/infrastructure/data/prisma/PrismaSweepLeases.js';
import { describeRunRetrospectiveStoreContract } from '../../port-contracts/RunRetrospectiveStore.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';
const RECONCILE_LEASE = 'run_insights.run_retrospective_settings:reconcile_lease';
const holder = `retrospective-contract:${randomUUID()}`;
let leaseRuntime: DatabaseRuntime | undefined;
let leaseTimer: ReturnType<typeof setInterval> | undefined;
let renewal = Promise.resolve();
let leaseLost = false;

beforeAll(async () => {
  leaseRuntime = new DatabaseRuntime({ connectionString, processName: 'retro-contract-lease' });
  await leaseRuntime.start();
  const leases = new PrismaSweepLeases(leaseRuntime.prisma);
  await vi.waitFor(
    async () => {
      expect(await leases.acquire(RECONCILE_LEASE, holder, 60_000)).toBe(true);
    },
    { timeout: 30_000, interval: 100 },
  );
  leaseTimer = setInterval(() => {
    renewal = leases.acquire(RECONCILE_LEASE, holder, 60_000).then(
      (held) => {
        if (!held) leaseLost = true;
      },
      () => {
        leaseLost = true;
      },
    );
  }, 15_000);
  leaseTimer.unref();
});

afterAll(async () => {
  if (leaseTimer !== undefined) clearInterval(leaseTimer);
  await renewal;
  if (leaseRuntime === undefined) return;
  try {
    await new PrismaSweepLeases(leaseRuntime.prisma).release(RECONCILE_LEASE, holder);
  } finally {
    await leaseRuntime.close();
  }
  expect(leaseLost).toBe(false);
});

describeRunRetrospectiveStoreContract('PrismaRunRetrospectiveStore', async () => {
  const runtime = new DatabaseRuntime({ connectionString, processName: 'retro-store-contract' });
  await runtime.start();
  const prisma = runtime.prisma;
  const retrospectives = new Set<string>();

  class ContractStore extends PrismaRunRetrospectiveStore {
    override create(retrospective: NewRetrospective) {
      retrospectives.add(retrospective.id);
      return super.create(retrospective);
    }
  }

  const store = new ContractStore(
    prisma,
    new PrismaSweepLeases(prisma),
    new PrismaSweepCursors(prisma),
    { leaseKey: `contract_lease:${randomUUID()}` },
  );
  return {
    store,
    analyses: new PrismaAnalysisStore(prisma),
    findings: new PrismaFindingStore(prisma),
    teardown: async () => {
      try {
        const retrospectiveId = { in: [...retrospectives] };
        await prisma.runRetrospectiveChange.deleteMany({ where: { retrospectiveId } });
        const decisions = await prisma.runRetrospectiveDecision.findMany({
          where: { retrospectiveId },
          select: { id: true },
        });
        await prisma.runRetrospectiveDecisionWorkItem.deleteMany({
          where: { decisionId: { in: decisions.map((d) => d.id) } },
        });
        await prisma.runRetrospectiveDecision.deleteMany({ where: { retrospectiveId } });
        await prisma.runRetrospectiveProposal.deleteMany({ where: { retrospectiveId } });
        await prisma.runRetrospectiveFollowUp.deleteMany({ where: { retrospectiveId } });
        await prisma.runRetrospective.deleteMany({ where: { id: retrospectiveId } });
        // Analyses and findings stay: both are immutable (`keep_ended` triggers), and the e2e
        // volume is throwaway; their ids are random, nothing else reads them.
      } finally {
        await runtime.close();
      }
    },
  };
});
