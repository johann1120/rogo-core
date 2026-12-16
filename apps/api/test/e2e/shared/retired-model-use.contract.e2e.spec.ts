/* eslint-disable security/detect-non-literal-fs-filename -- literal repository-owned migration URL. */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';

it('removes only the retired obligation judge model-use row without changing active choices', async () => {
  const runtime = new DatabaseRuntime({
    connectionString:
      process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
    processName: 'retired-use-proof',
    applicationPoolMax: 1,
  });
  const migration = await readFile(
    new URL(
      '../../../prisma/migrations/20261112120000_retire_obligation_judge_use/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const sql = "DELETE FROM models.model_uses WHERE use_id = 'ask.obligation_judge';";
  expect(
    migration
      .split('\n')
      .filter((line) => !line.startsWith('--'))
      .join('\n')
      .trim(),
  ).toBe(sql);
  try {
    await runtime.start();
    await expect(
      runtime.prisma.$transaction(async (tx) => {
        await tx.modelUse.upsert({
          where: { useId: 'ask.obligation_judge' },
          create: {
            useId: 'ask.obligation_judge',
            entryId: null,
            fallbackEntryIds: [],
            updatedBy: 'proof',
          },
          update: { entryId: null, fallbackEntryIds: [], updatedBy: 'proof' },
        });
        const before = await tx.modelUse.findMany({
          where: { useId: { not: 'ask.obligation_judge' } },
          orderBy: { useId: 'asc' },
        });
        await tx.$executeRawUnsafe(sql);
        expect(
          await tx.modelUse.findUnique({ where: { useId: 'ask.obligation_judge' } }),
        ).toBeNull();
        expect(
          await tx.modelUse.findMany({
            where: { useId: { not: 'ask.obligation_judge' } },
            orderBy: { useId: 'asc' },
          }),
        ).toEqual(before);
        throw new Error('rollback-owned-proof');
      }),
    ).rejects.toThrow('rollback-owned-proof');
  } finally {
    await runtime.close();
  }
});
