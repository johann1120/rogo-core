import { InMemoryAnalysisStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryRunRetrospectiveStore } from '../../src/run-insights/core/run-retrospectives/ports/__fakes__/InMemoryRunRetrospectiveStore.js';

import { describeRunRetrospectiveStoreContract } from './RunRetrospectiveStore.contract.js';

describeRunRetrospectiveStoreContract('InMemoryRunRetrospectiveStore', () => {
  const analyses = new InMemoryAnalysisStore();
  const store = new InMemoryRunRetrospectiveStore({ findings: () => analyses.findings });
  return Promise.resolve({ store, analyses, findings: analyses });
});
