// A panel member's delivery as the consolidator weighs it (review-panels 3.4), read off its record
// through the delivery reader (plan-review-on-the-shared-doer-reviewer-base 2.6) — either layout.
// Out of `domain/activity-panel.ts`, which the Temporal workflow bundles: nothing the workflow
// runs reads a member's payload.

import { readDelivery, readReviewerVerdict } from '../../doer-reviewer/delivery.js';

/**
 * A member's delivered payload: a reviewer's verdict (its `structuredVerdict` copy in the legacy
 * layout, its payload in the delivery layout), else a structured doer output's payload — the same
 * shape the consolidator submits, so a mode reads members and the consolidated submission alike —
 * else the whole output.
 */
export function memberPayloadOf(outputData: Record<string, unknown>): unknown {
  const delivery = readDelivery(outputData);
  const verdict = delivery.read.payloads.verdictOnly;
  if (verdict !== null) return verdict;
  const payload = delivery.read.payloads.stored;
  if (delivery.shape === 'structured' && payload !== null) return payload;
  return outputData;
}

/** Whether a member's delivery rejected — the gate interpreter's own reading of its `decision`. */
export function memberRejected(outputData: Record<string, unknown>): boolean {
  return readReviewerVerdict(outputData).decision === 'rejected';
}
