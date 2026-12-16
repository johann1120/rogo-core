import { FakeFinishedActivities } from '../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import { describeFinishedActivities } from './FinishedActivities.contract.js';

describeFinishedActivities('FakeFinishedActivities', (changes) => {
  const fake = new FakeFinishedActivities();
  for (const change of changes) fake.set(change.id, change.history);
  return fake;
});
