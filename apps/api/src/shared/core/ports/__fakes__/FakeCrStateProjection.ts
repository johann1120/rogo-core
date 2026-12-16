// The workflow's progress on the fakes (one-cr-store 8.6): the one implementation,
// `CrStoreStateProjection`, over the in-memory CR store — `doc.progress` written through the same
// rules, fence and receipts as Postgres, its `cr.state.changed` event appended by the store. The
// change request's title and its start's claim are read from the in-memory rows.

import { CrStoreStateProjection } from '../../../../change-requests/core/state/cr-store-state-projection.js';
import { FakeCrStore } from './FakeCrStore.js';
import type { InMemoryStore } from './store.js';

export class FakeCrStateProjection extends CrStoreStateProjection {
  constructor(store: InMemoryStore, crStore: FakeCrStore = new FakeCrStore(store)) {
    super(
      () => crStore,
      (crId) => {
        const cr = store.changeRequests.get(crId);
        return Promise.resolve(
          cr === undefined ? null : { title: cr.title, startedBy: cr.startedBy ?? null },
        );
      },
      (crId) => Promise.resolve(store.crDefinitions.get(crId) ?? null),
    );
  }
}
