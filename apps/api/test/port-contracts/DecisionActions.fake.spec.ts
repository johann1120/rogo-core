// The IDecisionActions contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/change-requests/decision-actions.contract.e2e.spec.ts.

import { FakeDecisionLog } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import { TestDecisionActions } from '../_helpers/store-records.js';
import { describeDecisionActionsContract } from './DecisionActions.contract.js';

describeDecisionActionsContract('CR store (fake)', () => {
  let n = 0;
  const log = new FakeDecisionLog();
  return Promise.resolve({
    actions: new TestDecisionActions(log),
    log,
    purpose: () => {
      n += 1;
      return `contract_${String(n)}`;
    },
  });
});
