// The IActionHistory contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/dispatch/action-history.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';
import { FakeActionHistory } from '../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';

import { describeActionHistoryContract } from './ActionHistory.contract.js';

describeActionHistoryContract('FakeActionHistory', () =>
  Promise.resolve({ port: new FakeActionHistory(), customer: () => randomUUID() }),
);
