import { type DefinitionSnapshot, hashDefinitions } from '../domain/definition-snapshot.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';

// A CR's recorded table is the authority for gate identities and bounds. Checking its hash
// prevents a damaged or mismatched snapshot from silently describing another gate.
export async function readGateDefinition(
  changeRequestId: string,
): Promise<DefinitionSnapshot | null> {
  const recorded = await getChangeRequestService().readDefinition(changeRequestId);
  if (recorded === null) return null;
  const definition = { cr: recorded.cr, phase: recorded.phase };
  if (hashDefinitions(definition) !== recorded.hash)
    throw new Error('the recorded workflow definition does not match its hash');
  return definition;
}
