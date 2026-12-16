// The improvement suggestion store's contract against Prisma on the e2e database (the runner
// ImprovementSuggestionStore.contract.ts names; the in-memory store runs it in `pnpm check`). Not
// in the kept smoke set: run alone on the e2e stack (`pnpm --filter @rogo/api exec vitest run
// --project e2e test/e2e/run-insights/improvement-suggestion-store.contract.e2e.spec.ts`). Its
// leases take a prefix of their own, so nothing the live api holds is touched.

import { randomUUID } from 'node:crypto';

import { PrismaImprovementSuggestionStore } from '../../../src/run-insights/infrastructure/data/prisma/improvement-suggestions/PrismaImprovementSuggestionStore.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { PrismaSweepLeases } from '../../../src/shared/infrastructure/data/prisma/PrismaSweepLeases.js';
import { describeImprovementSuggestionStoreContract } from '../../port-contracts/ImprovementSuggestionStore.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';

describeImprovementSuggestionStoreContract('PrismaImprovementSuggestionStore', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'improvement-suggestion-store-contract',
  });
  await runtime.start();
  const { prisma } = runtime;
  const created = new Set<string>();
  const leasePrefix = `contract:improvement_suggestions:${randomUUID()}`;

  class ContractStore extends PrismaImprovementSuggestionStore {
    override create(suggestion: Parameters<PrismaImprovementSuggestionStore['create']>[0]) {
      created.add(suggestion.id);
      return super.create(suggestion);
    }
  }

  return {
    store: new ContractStore(prisma, new PrismaSweepLeases(prisma), { leasePrefix }),
    teardown: async () => {
      try {
        await prisma.improvementSuggestion.deleteMany({ where: { id: { in: [...created] } } });
        await prisma.sweepLease.deleteMany({ where: { key: { startsWith: leasePrefix } } });
      } finally {
        await runtime.close();
      }
    },
  };
});
