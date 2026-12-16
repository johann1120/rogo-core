import type { DefinitionSnapshot } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

// Standalone history specs declare the exact table their on-disk step-folder fixtures use.
export function gateDefinitionFixture(): Promise<DefinitionSnapshot> {
  return Promise.resolve({
    cr: buildDefaultDefinition('cr'),
    phase: buildDefaultDefinition('phase'),
  });
}
