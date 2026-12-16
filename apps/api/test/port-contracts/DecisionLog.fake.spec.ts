// The IDecisionLog contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/change-requests/decision-log.contract.e2e.spec.ts.

import { FakeDecisionLog } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';

import { describeDecisionLogContract } from './DecisionLog.contract.js';

describeDecisionLogContract('FakeDecisionLog', () => {
  let n = 0;
  return Promise.resolve({
    log: new FakeDecisionLog(),
    purpose: () => {
      n += 1;
      return `contract_${String(n)}`;
    },
  });
});
