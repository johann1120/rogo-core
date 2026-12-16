// A ledger row's subject (_plans/jev/jev-pilots-implementation.md 5.2): one row per (item,
// delivery), whoever asks — the parallel reviewers of a round share it.
//
//   ledger:<change request>:<gate stepIndex>:<phase | cr>:<round>:<delivery commit>:<item key>
//
// The delivery's commit (its first 12 hex) is part of the delivery's identity: a Resume runs a gate
// again from cycle 1, so (gate, phase, round) alone repeats with another delivery. Never `try`, the
// subject kind of `pnpm decide:try`'s sample rows.

import type { GatePosition } from '../../gate-history/gate.js';
import type { DecisionSubject } from '../types.js';

export const LEDGER_SUBJECT_KIND = 'ledger';

// The delivery an item is judged against.
export interface DeliveryIdentity {
  readonly changeRequestId: string;
  readonly gateStepIndex: number;
  // The phase row of a phase gate; null at the change request's level.
  readonly phaseId: string | null;
  readonly round: number;
  // The commit that delivered it.
  readonly commit: string;
}

const COMMIT_CHARS = 12;

export function ledgerSubject(delivery: DeliveryIdentity, itemKey: string): DecisionSubject {
  return {
    kind: LEDGER_SUBJECT_KIND,
    key: [
      delivery.changeRequestId,
      String(delivery.gateStepIndex),
      delivery.phaseId ?? 'cr',
      String(delivery.round),
      delivery.commit.slice(0, COMMIT_CHARS),
      itemKey,
    ].join(':'),
  };
}

export interface LedgerGate {
  readonly stepIndex: number;
  readonly policy: 'all' | 'majority';
}

// The owning gate's identity and policy travel with the position; reading today's table here
// would change the subject and verdict policy of a CR that already froze another definition.
export function ledgerGateOf(position: GatePosition): LedgerGate | null {
  return { stepIndex: position.stepIndex, policy: position.approvalPolicy };
}
