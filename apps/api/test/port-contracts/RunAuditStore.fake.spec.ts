import { InMemoryRunAuditStore } from '../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';

import { describeRunAuditStoreContract } from './RunAuditStore.contract.js';

describeRunAuditStoreContract('InMemoryRunAuditStore', () => {
  const store = new InMemoryRunAuditStore();
  return Promise.resolve({ store, stampAudits: (ids, utcText) => store.stampAudits(ids, utcText) });
});
