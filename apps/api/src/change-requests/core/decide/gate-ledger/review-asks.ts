// What a review asked its producer to change — the one reader (`StructuredContract.reviewAsks`).
//
// Every review contract says, in its own words, what a rejection of it asks for: a code review's
// findings, a design or plan review's must-fixes and questions, a final review's issues. The gate
// ledger reads it to carry those asks into the producer's next round; the change request snapshot
// serves it on each reviewer record so a reader shows the same asks the producer was given, never
// a guess at the payload's field names.
//
// Pure, but for the line a contract that throws on its own input leaves.

import { isRecord } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { getDeliverableSpec, hasDeliverableSpec } from '../../deliverables/roster.js';
import { readReviewerVerdict } from '../../doer-reviewer/delivery.js';
import type { ReviewAsk } from '../../structured-contract/contract.js';
import { getStructuredContract } from '../../structured-contract/registry.js';

// A contract's own asks for a payload it accepted; null when it names none (or is not registered).
export function contractAsks(
  contractId: string,
  payload: Record<string, unknown>,
  refutedIds: ReadonlySet<string>,
): ReviewAsk[] | null {
  try {
    const contract = getStructuredContract(contractId);
    return contract.reviewAsks === undefined ? null : contract.reviewAsks(payload, { refutedIds });
  } catch (error) {
    getLogger().warn({ err: error, contractId }, 'gate_ledger.review_asks.failed');
    return null;
  }
}

// What one record of a step asked for, read from its stored output the way the gate ledger reads
// its committed `result.json`: its step's spec validates the payload and gives the outcome, and
// only a rejection asks for anything (`[]` for an approval). Null when the record is no structured
// review: a step whose contract names no asks, a prose or report step, a record with no payload,
// or one its spec does not accept.
//
// The L3 refuter's verdicts are not read here: a finding it killed is still listed.
export function recordReviewAsks(
  activityType: string,
  outputData: Record<string, unknown> | null,
): ReviewAsk[] | null {
  if (!hasDeliverableSpec(activityType)) return null;
  const spec = getDeliverableSpec(activityType);
  if (spec.kind !== 'structured' || spec.contractId === undefined) return null;
  // The stored payload, else a legacy record's `structuredVerdict` copy.
  const read = outputData === null ? null : readReviewerVerdict(outputData).read.payloads;
  const payload = read === null ? undefined : (read.stored ?? read.verdictOnly);
  if (!isRecord(payload)) return null;
  let validation: ReturnType<typeof spec.validate>;
  try {
    validation = spec.validate(JSON.stringify(payload));
  } catch (error) {
    getLogger().debug({ err: error, stepActivityType: activityType }, 'review_asks.unvalidated');
    return null;
  }
  if (!validation.ok) return null;
  const asks = contractAsks(spec.contractId, validation.result.payload ?? payload, new Set());
  if (asks === null) return null;
  return validation.result.outcome === 'rejected' ? asks : [];
}
