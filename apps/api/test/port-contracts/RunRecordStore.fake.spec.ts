import { InMemoryRunRecordStore } from '../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';

import { describeRunRecordStoreContract } from './RunRecordStore.contract.js';

describeRunRecordStoreContract('InMemoryRunRecordStore', () => {
  const store = new InMemoryRunRecordStore();
  return Promise.resolve({
    writer: store,
    reader: store,
    catalog: store,
    ledger: store,
    outbox: store,
    purge: store,
  });
});
