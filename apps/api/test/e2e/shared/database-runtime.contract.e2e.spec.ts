import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { databaseTransactionsHarness } from '../../_helpers/database-transactions.js';
import { databaseTransactionsContract } from '../../port-contracts/DatabaseTransactions.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo';

databaseTransactionsContract('DatabaseRuntime PostgreSQL', async () => {
  const runtime = new DatabaseRuntime({
    connectionString,
    processName: 'contract/api',
    applicationPoolMax: 1,
  });
  const table = `database_runtime_${randomUUID().replaceAll('-', '')}`;
  await runtime.start();
  await runtime.prisma.$executeRawUnsafe(`CREATE SCHEMA "${table}"`);
  await runtime.prisma.$executeRawUnsafe(
    `CREATE TABLE "${table}"."probe" (value integer NOT NULL)`,
  );
  return databaseTransactionsHarness(runtime.prisma, table, async () => {
    try {
      await runtime.prisma.$executeRawUnsafe(`DROP SCHEMA "${table}" CASCADE`);
    } finally {
      await runtime.close();
    }
  });
});

it('uses distinct real application and diagnostics connections with their own process-scoped identity', async () => {
  const runtime = new DatabaseRuntime({
    connectionString: `${connectionString}${connectionString.includes('?') ? '&' : '?'}application_name=must-be-overridden`,
    processName: 'contract/worker',
    applicationPoolMax: 1,
  });
  try {
    await runtime.start();
    const rows = await runtime.prisma.$queryRaw<
      { application_name: string; pid: number }[]
    >`SELECT current_setting('application_name') AS application_name, pg_backend_pid() AS pid`;
    const diagnostic = await runtime.queryDiagnostics<{ application_name: string; pid: number }>(
      "SELECT current_setting('application_name') AS application_name, pg_backend_pid() AS pid",
    );
    expect(rows[0]?.application_name).toBe(runtime.applicationState().applicationName);
    expect(diagnostic[0]?.application_name).toBe(runtime.diagnosticsState().applicationName);
    expect(rows[0]?.pid).not.toBe(diagnostic[0]?.pid);
    expect(runtime.applicationState().max).toBe(1);
    expect(runtime.diagnosticsState().max).toBe(1);
  } finally {
    await runtime.close();
  }
});
