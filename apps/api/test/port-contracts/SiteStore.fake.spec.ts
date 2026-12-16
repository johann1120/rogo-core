import { randomUUID } from 'node:crypto';
import { FakeSiteStore } from '../../src/organization/core/ports/__fakes__/FakeSiteStore.js';
import { describeSiteStore } from './SiteStore.contract.js';

describeSiteStore('FakeSiteStore', () => {
  const customers: [string, string, string] = [randomUUID(), randomUUID(), randomUUID()];
  return { store: new FakeSiteStore(customers), customers };
});
