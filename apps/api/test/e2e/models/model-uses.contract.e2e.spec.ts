// The public ModelUses contract on PostgreSQL, in a rolled-back transaction so no global
// catalog choice or provider remains changed. Kept outside the fixed smoke set.
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaModelUses } from '../../../src/models/infrastructure/data/prisma/PrismaModelUses.js';
import { PrismaProviderRegistry } from '../../../src/models/infrastructure/data/prisma/PrismaProviderRegistry.js';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import {
  describeModelUsesContract,
  type ModelUsesContractHarness,
} from '../../port-contracts/ModelUses.contract.js';

const rollback = new Error('Roll back isolated model-use fixture');
describeModelUsesContract('PostgreSQL', async () => {
  const runtime = new DatabaseRuntime({
    connectionString:
      process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
    processName: 'model-use-history-contract',
  });
  await runtime.start();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (harness: ModelUsesContractHarness) => void;
  let failed!: (error: unknown) => void;
  const prepared = new Promise<ModelUsesContractHarness>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const transaction = runtime.prisma.$transaction(
    async (tx) => {
      const useIds = ['decide.gate_comment_addressed', 'decide.tool_call_guard'] as const;
      await tx.modelUse.deleteMany({ where: { useId: { in: [...useIds] } } });
      const providerId = `model_use_contract_${randomUUID().replaceAll('-', '')}`;
      await tx.provider.create({ data: { id: providerId, kind: 'typesafe', wire: 'system_one' } });
      const entries = { a: randomUUID(), b: randomUUID(), c: randomUUID(), off: randomUUID() };
      for (const [name, id] of Object.entries(entries)) {
        await tx.modelEntry.create({
          data: {
            id,
            providerId,
            servedName: name,
            label: name,
            ...(name === 'off' ? { disabledAt: new Date() } : {}),
          },
        });
      }
      const client = tx as unknown as PrismaClient;
      const uses = new PrismaModelUses(client, {
        registry: new PrismaProviderRegistry(client),
        cacheMs: 0,
      });
      ready({
        uses,
        useIds,
        entries,
        markInactive: async (useId, reason) => {
          await tx.$executeRaw`UPDATE models.model_uses SET inactive_reason = ${reason} WHERE use_id = ${useId}`;
        },
        teardown: async () => {
          release();
          try {
            await transaction;
          } catch (error) {
            if (error !== rollback) throw error;
          } finally {
            await runtime.close();
          }
        },
      });
      await held;
      throw rollback;
    },
    { timeout: 60_000 },
  );
  void transaction.catch(failed);
  try {
    return await prepared;
  } catch (error) {
    await runtime.close();
    throw error;
  }
});
