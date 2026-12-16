import { randomUUID } from 'node:crypto';
import { disposalHarness } from '../../_helpers/transaction-disposal-harness.js';
import { ObservedPgPool } from '../../_helpers/transaction-disposal-pg.js';
import { transactionDisposalContract } from '../../port-contracts/TransactionDisposal.contract.js';

transactionDisposalContract('real isolated PostgreSQL', async () => {
  const pool = new ObservedPgPool({
    connectionString:
      process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
    max: 1,
  });
  const schema = `transaction_disposal_${randomUUID().replaceAll('-', '')}`;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await pool.query(`CREATE TABLE "${schema}"."probe" (value integer NOT NULL)`);
  pool.controls.events.length = 0;
  return disposalHarness(pool, pool.controls, schema, async () => {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  });
});
