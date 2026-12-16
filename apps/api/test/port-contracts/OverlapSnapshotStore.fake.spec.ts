import { FakeOverlapSnapshotStore } from '../../src/dispatch/core/ports/__fakes__/FakeOverlapSnapshotStore.js';
import { FakePublicationTransaction } from '../../src/shared/core/ports/__fakes__/FakePublicationTransaction.js';
import { overlapSnapshotFixture } from '../_helpers/overlap-snapshot.js';
import { overlapSnapshotStoreContract } from './OverlapSnapshotStore.contract.js';

overlapSnapshotStoreContract('fake', () =>
  Promise.resolve({
    inTransaction: FakePublicationTransaction.run,
    store: new FakeOverlapSnapshotStore(),
    snapshot: overlapSnapshotFixture().snapshot,
  }),
);
