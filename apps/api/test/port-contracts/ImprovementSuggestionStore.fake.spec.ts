import { InMemoryImprovementSuggestionStore } from '../../src/run-insights/core/improvement-suggestions/ports/__fakes__/InMemoryImprovementSuggestionStore.js';

import { describeImprovementSuggestionStoreContract } from './ImprovementSuggestionStore.contract.js';

describeImprovementSuggestionStoreContract('InMemoryImprovementSuggestionStore', () =>
  Promise.resolve({ store: new InMemoryImprovementSuggestionStore() }),
);
