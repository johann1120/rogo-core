import { randomUUID } from 'node:crypto';
import { FakeCustomerReleaseStore } from '../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseStore.js';
import { describeCustomerReleaseStore } from './CustomerReleaseStore.contract.js';

describeCustomerReleaseStore('FakeCustomerReleaseStore', () => ({
  store: new FakeCustomerReleaseStore(),
  repositories: [randomUUID(), randomUUID()],
}));
