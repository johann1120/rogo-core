// Compatibility projection only. Registered readers and pure rules own every resource decision.
import type { PlannedDatabaseTarget } from '@rogo/api-schemas';
import type { PathBlobChange } from '../../../shared/core/ports/GitService.port.js';
import { resourcesOf } from './resource-evidence.js';
import {
  defaultOverlapResources,
  type ResourceExtraction,
  type ResourceRegistry,
} from './resources/index.js';

export function plannedDatabaseKeysOf(
  targets: readonly PlannedDatabaseTarget[],
  sources: ReadonlyMap<string, string | null>,
  registry: ResourceRegistry = defaultOverlapResources,
): string[] {
  return plannedDatabaseKeysFrom(
    registry.extract({ changes: [], plannedTargets: targets, sources }),
  );
}

export function plannedDatabaseKeysFrom(extraction: ResourceExtraction): string[] {
  // ResourceFact is a complete identity; unresolved evidence lives only in unknown.
  return [
    ...new Set(
      extraction.facts
        .filter((fact) => fact.kind === 'database' && fact.provenance.source === 'planned')
        .map((fact) => fact.key),
    ),
  ].toSorted((a, b) => a.localeCompare(b));
}

interface FloorParty {
  readonly changes: readonly PathBlobChange[];
  readonly databaseKeys?: readonly string[];
  readonly resources?: ResourceExtraction;
}
export function collisionFloor(
  evidence: { readonly left: FloorParty; readonly right: FloorParty },
  registry: ResourceRegistry = defaultOverlapResources,
): string | null {
  return registry.collision({
    left: resourcesOf(evidence.left, registry),
    right: resourcesOf(evidence.right, registry),
  });
}
