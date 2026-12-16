import type { OverlapParty } from './evidence.js';
import { defaultOverlapResources, type ResourceRegistry } from './resources/index.js';
import type { ResourceExtraction } from './resources/types.js';

export function resourcesOf(
  party: Pick<OverlapParty, 'changes' | 'databaseKeys' | 'resources'>,
  registry: ResourceRegistry = defaultOverlapResources,
): ResourceExtraction {
  return (
    party.resources ??
    registry.extract({
      changes: party.changes,
      ...(party.databaseKeys === undefined ? {} : { databaseKeys: party.databaseKeys }),
    })
  );
}
