// The IRedoRequests contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/change-requests/redo-requests.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { describeRedoRequestsContract } from './RedoRequests.contract.js';

describeRedoRequestsContract('TestRedoRequests', () =>
  Promise.resolve({
    port: new TestRedoRequests(),
    seedChangeRequest: () => Promise.resolve(randomUUID()),
  }),
);
