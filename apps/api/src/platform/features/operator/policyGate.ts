// K2 — the PolicyGate. Decides, per remediation kind, whether the Operator may
// run it automatically or must ask a human first. This is the "control" the whole
// design hangs on: the safety is in keeping the auto bucket small and conservative,
// not in the gate mechanism (which is trivial).
//
// v1 policy is APPROVAL-ONLY: `autoKinds` is empty, so EVERY remediation waits for
// a human. "Make it more auto" = adding a proven-reversible kind to `autoKinds`
// (later, with confidence + blast-radius gates on top). Pure + unit-tested.

import type { RemediationGate, RemediationKind } from '../../core/domain/remediation.js';

export interface RemediationPolicy {
  // Kinds allowed to run WITHOUT approval. Empty = approval-by-default (v1).
  autoKinds: readonly RemediationKind[];
}

// The v1 default: nothing auto-runs.
export const APPROVAL_ONLY_POLICY: RemediationPolicy = { autoKinds: [] };

export function gateFor(kind: RemediationKind, policy: RemediationPolicy): RemediationGate {
  return policy.autoKinds.includes(kind) ? 'auto' : 'approval';
}
