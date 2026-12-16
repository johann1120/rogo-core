import { randomUUID } from 'node:crypto';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { describePeopleStore } from './PeopleStore.contract.js';

describePeopleStore('FakePeopleStore', () => {
  const places = (['client', 'customer', 'product', 'project'] as const).map((kind) => ({
    kind,
    id: randomUUID(),
  }));
  return { store: new FakePeopleStore(places), places };
});
