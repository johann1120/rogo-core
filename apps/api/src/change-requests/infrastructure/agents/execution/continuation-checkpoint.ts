import type { AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import type { BudgetContinuationOwner } from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { IArtifactPersister } from '../../../core/ports/ArtifactPersister.port.js';
import {
  parsedBudgetContinuation,
  sameBudgetOwner,
} from '../../../core/structured-contract/budget-continuation-state.js';
import { resolveBudgetContinuations } from './budget-continuations.js';

// closeRecord replaces output wholesale. Preserve the complete current draft outside it and
// attach only this small indirection to the new result, without reviving old routing fields.
export async function checkpointContinuationOutput(
  recordId: string,
  result: AgentResult,
  persister: IArtifactPersister,
  owner?: BudgetContinuationOwner,
): Promise<unknown> {
  const output = result.outputData ?? undefined;
  // Only the validated execution capability authorizes continuation state access.
  // Ordinary attempts need no draft read, including asked and stepped-in results.
  if (result.status === 'success' || owner === undefined) return output;
  if (owner.activityRecordId !== recordId)
    throw new Error('Continuation close checkpoint has a foreign record');
  const draft = await persister.readOutputData(recordId);
  if (draft?.['budgetContinuation'] === undefined) return output;
  const envelope = parsedBudgetContinuation(draft['budgetContinuation']);
  if (!sameBudgetOwner(envelope.owner, owner))
    throw new Error('Continuation close checkpoint has a foreign owner');
  const ref = await resolveBudgetContinuations(envelope.owner).persistCheckpoint(envelope.owner, {
    payload: draft['submitted'] ?? null,
    draft,
    report: { purpose: 'closed_record', status: result.status },
    agentSessionId: null,
  });
  return {
    ...output,
    budgetContinuationCheckpoint: { version: 1, ref },
  };
}
