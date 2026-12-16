// K2 — the Operator's remediation domain. A remediation is a TYPED, REVERSIBLE
// action the Operator can propose to un-stick a change-request. v1 ships two,
// both non-destructive:
//   • redrive_workflow — signal the CR workflow to `resume` (un-park a
//     blocked/paused workflow); reverses cleanly (it just wakes the interpreter).
//   • restart_session  — interrupt a hung interactive session and tear it down so
//     the ticket stays pending + re-openable (no work lost).
// Destructive actions (cancel a CR, delete state) are deliberately NOT here yet —
// they land only once they're both approval-gated AND proven.

export type RemediationKind = 'redrive_workflow' | 'restart_session';

// The concrete, typed action to apply. `ticketId` is required for restart_session.
export interface RemediationAction {
  kind: RemediationKind;
  changeRequestId: string;
  ticketId?: string;
}

export interface RemediationOutcome {
  ok: boolean;
  detail: string;
}

// A proposal moves: awaiting_approval → (approved →) executed | failed, or → denied.
// It NEVER executes without a human decision in v1 (approval-by-default).
export type ProposalStatus = 'awaiting_approval' | 'executed' | 'failed' | 'denied';

// How the policy gate classified this remediation. v1 always yields 'approval'
// (nothing auto-runs); 'auto' becomes reachable as specific kinds are promoted.
export type RemediationGate = 'auto' | 'approval';

export interface RemediationProposal {
  id: string;
  changeRequestId: string;
  kind: RemediationKind;
  action: RemediationAction;
  // Why the Operator thinks this is wrong + what it proposes — lifted from the
  // K1 triage verdict so a human approving has the reasoning in front of them.
  problem: string;
  triageSeverity: string;
  rationale: string;
  gate: RemediationGate;
  status: ProposalStatus;
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  outcome?: RemediationOutcome;
}
