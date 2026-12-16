import { disposalHarness } from '../_helpers/transaction-disposal-harness.js';
import { FakeDisposalPool } from '../_helpers/transaction-disposal-pg.js';
import { transactionDisposalContract } from './TransactionDisposal.contract.js';

transactionDisposalContract('fake public pg protocol', () => {
  const pool = new FakeDisposalPool({ max: 1 });
  return disposalHarness(pool, pool.controls, 'transaction_disposal_fa', () => Promise.resolve());
});
