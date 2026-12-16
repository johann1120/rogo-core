import { resourceFact } from './facts.js';
import type { ResourceExtractor, ResourceInput } from './types.js';
// Persisted planned-key metadata remains readable; no source is reparsed here.
export const legacyDatabaseResourceExtractor: ResourceExtractor = Object.freeze({
  id: 'retained-database-keys',
  version: '1',
  description: 'Retained exact model/table keys remain authoritative planned database identities.',
  extract(input: ResourceInput) {
    return {
      facts: (input.databaseKeys ?? []).map((key, index) =>
        resourceFact('retained-database-keys', 'database', key, null, 'legacy', index),
      ),
      unknown: [],
      handledPaths: [],
      handledTargets: [],
    };
  },
});
