// Builders for the review protocol's specs: a gate's deliveries as the delivery reader reads them.

import type {
  ProtocolAttestation,
  ProtocolEntry,
  ProtocolFinding,
} from '../../../../src/change-requests/core/review-protocol/deliveries.js';

export function doer(): ProtocolEntry {
  return { side: 'doer', author: { activityType: 'solution_architect', memberKey: null } };
}

// One attestation row as a reviewer's adapter reads it: on the doer's list unless another producer
// is named (a code review attests the design's and the plan's lists too —
// in-session-doer-validation 9.2).
export function attestation(
  obligationId: string,
  assessment: ProtocolAttestation['assessment'],
  activityType = 'solution_architect',
): ProtocolAttestation {
  return { activityType, obligationId, assessment };
}

export function reviewer(
  activityType: string,
  parts: {
    findings?: ProtocolFinding[];
    attestations?: ProtocolAttestation[];
  } = {},
): ProtocolEntry {
  return {
    side: 'reviewer',
    author: { activityType, memberKey: null },
    findings: parts.findings ?? [],
    attestations: parts.attestations ?? [],
  };
}

// A finding with `over` applied; a field set to undefined is left out.
export function finding(
  id: string,
  over: { [K in keyof ProtocolFinding]?: ProtocolFinding[K] | undefined } = {},
): ProtocolFinding {
  const merged: Record<string, unknown> = {
    id,
    obligationId: 'check.side-effects#2',
    anchor: 'design#approach',
    text: 'The retry writes the row twice.',
    blocking: true,
    toHold: 'Name the idempotency key the retry writes under.',
    confidence: 'high',
    ...over,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as unknown as ProtocolFinding;
}

/** The value, or a failed test when it is missing. */
export function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}
