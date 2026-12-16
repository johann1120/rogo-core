// `recover_cr`'s operation as the fakes suite wires it: the real `CoreCrRecovery` over the facts of
// the in-memory store, with the in-flight view's default thresholds.

import type { InMemoryStore } from '../../../../shared/core/ports/__fakes__/store.js';
import { FakePipelineFacts } from '../../pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import { DEFAULT_THRESHOLDS } from '../../pipeline/in-flight/__fakes__/in-memory-pipeline-view.js';
import { getActivityCatalog } from '../../ports/ActivityCatalog.port.js';
import { CoreCrRecovery, type CrRecoveryDeps } from '../recovery.js';

export function inMemoryCrRecovery(
  store: InMemoryStore,
  overrides: Partial<CrRecoveryDeps> = {},
): CoreCrRecovery {
  return new CoreCrRecovery({
    facts: new FakePipelineFacts(store),
    activityNames: async () => {
      const catalog = await getActivityCatalog().list({ limit: 500 });
      return new Map(catalog.data.map((a) => [a.activityType, a.displayName]));
    },
    thresholds: DEFAULT_THRESHOLDS,
    now: () => new Date(),
    ...overrides,
  });
}
