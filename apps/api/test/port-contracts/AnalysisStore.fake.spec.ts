import { InMemoryAnalysisStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';

import { describeAnalysisStoreContract } from './AnalysisStore.contract.js';

describeAnalysisStoreContract('InMemoryAnalysisStore', () => {
  const store = new InMemoryAnalysisStore();
  return Promise.resolve({ analyses: store, findings: store });
});
