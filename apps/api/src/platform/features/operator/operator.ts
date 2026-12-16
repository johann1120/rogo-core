// K2 — the Rogo Operator, v1: PROPOSE-AND-APPROVE. It diagnoses a change-request
// with the K1 triage agent, maps the verdict to a typed reversible remediation,
// and — because the policy is approval-by-default — records a PROPOSAL and asks a
// human, executing nothing on its own. A human then approves (→ the remediation
// runs through IRemediation) or denies. Every step is audit-logged (pino) and the
// proposal record carries the reasoning + outcome.
//
// This is an in-process feature (not yet a durable Temporal workflow) — safe
// precisely because nothing acts without approval. See _plans/k2-operator.md.

import { randomUUID } from 'node:crypto';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getLogger } from '../../../logger.js';
import { conflict, notFound } from '../../../shared/features/_shared/httpErrors.js';
import type { RemediationAction, RemediationProposal } from '../../core/domain/remediation.js';
import { getNotificationService } from '../../core/ports/NotificationService.port.js';
import { getRemediation } from '../../core/ports/Remediation.port.js';
import { getRemediationProposalStore } from '../../core/ports/RemediationProposalStore.port.js';
import type { TriageReport } from '../triage/triage.js';
import { triageCr } from '../triage/triage.js';

import { APPROVAL_ONLY_POLICY, gateFor } from './policyGate.js';

// v1 recipient of approval requests — a placeholder for a real on-call/operator
// role. Kept explicit (not env-sniffed) so it's obvious this is a stand-in.
const OPERATOR_RECIPIENT = 'operator';

// Map a triage verdict to the concrete remediation to propose, or null when there
// is nothing the Operator can safely act on (healthy, or not a stuck/session case
// v1 handles). Never invents an action it can't justify from the verdict.
async function mapToRemediation(report: TriageReport): Promise<RemediationAction | null> {
  const { crId, verdict, evidence } = report;
  if (verdict.severity === 'info') return null;

  const component = verdict.suspectedComponent.toLowerCase();

  // A hung interactive session → interrupt + restart it (needs a live ticket).
  if (component.includes('session')) {
    const open = await getInteractiveTicketService().listPendingForCr(crId);
    const ticket = open[0];
    if (ticket) return { kind: 'restart_session', changeRequestId: crId, ticketId: ticket.id };
  }

  // A stuck / closed-while-non-terminal workflow → re-drive it (resume signal).
  if (
    component.includes('workflow') ||
    component.includes('temporal') ||
    evidence.staleness.stale
  ) {
    return { kind: 'redrive_workflow', changeRequestId: crId };
  }

  return null;
}

function severityToNotification(severity: string): 'info' | 'warning' | 'error' {
  if (severity === 'critical') return 'error';
  if (severity === 'high' || severity === 'medium') return 'warning';
  return 'info';
}

/**
 * Diagnose a CR and, if there's a safe remediation for it, record a proposal and
 * request human approval. Returns the proposal, or null when triage says the CR is
 * healthy / there's nothing the Operator can safely act on. Dedupes: an existing
 * open proposal for the CR is returned as-is (never two pending on one CR).
 * Throws a structured notFound for an unknown CR (via triage's existence gate).
 */
export async function proposeRemediation(crId: string): Promise<RemediationProposal | null> {
  const store = getRemediationProposalStore();
  const existing = store.openForCr(crId);
  if (existing) return existing;

  const report = await triageCr(crId);
  const action = await mapToRemediation(report);
  if (!action) return null;

  const { verdict } = report;
  const proposal: RemediationProposal = {
    id: randomUUID(),
    changeRequestId: crId,
    kind: action.kind,
    action,
    problem: verdict.summary,
    triageSeverity: verdict.severity,
    rationale: verdict.suggestedRemediation,
    gate: gateFor(action.kind, APPROVAL_ONLY_POLICY),
    status: 'awaiting_approval',
    createdAt: new Date().toISOString(),
  };
  store.put(proposal);

  await getNotificationService().create({
    changeRequestId: crId,
    recipientUserId: OPERATOR_RECIPIENT,
    type: 'review_requested',
    severity: severityToNotification(verdict.severity),
    title: `Operator proposes: ${action.kind} for CR`,
    message: `${verdict.summary}\n\nProposed fix (needs approval): ${action.kind}. ${verdict.suggestedRemediation}`,
  });

  getLogger().info(
    { changeRequestId: crId, proposalId: proposal.id, kind: action.kind, gate: proposal.gate },
    'operator.proposal.created',
  );
  return proposal;
}

function requireOpenProposal(id: string): RemediationProposal {
  const proposal = getRemediationProposalStore().get(id);
  if (!proposal) throw notFound('RemediationProposal', id);
  if (proposal.status !== 'awaiting_approval') {
    throw conflict(`proposal ${id} is already ${proposal.status}`);
  }
  return proposal;
}

/**
 * Approve a proposal → execute the remediation through IRemediation. The proposal
 * is updated with the outcome (executed | failed) and the decision is audit-logged.
 */
export async function approveProposal(id: string, approver: string): Promise<RemediationProposal> {
  const proposal = requireOpenProposal(id);
  const outcome = await getRemediation().apply(proposal.action);

  const decided: RemediationProposal = {
    ...proposal,
    status: outcome.ok ? 'executed' : 'failed',
    decidedBy: approver,
    decidedAt: new Date().toISOString(),
    outcome,
  };
  getRemediationProposalStore().put(decided);

  getLogger().info(
    {
      changeRequestId: proposal.changeRequestId,
      proposalId: id,
      kind: proposal.kind,
      approver,
      ok: outcome.ok,
      detail: outcome.detail,
    },
    'operator.proposal.approved',
  );
  return decided;
}

/**
 * Deny a proposal — nothing executes; the decision is recorded + logged. Returns a
 * Promise for API symmetry with approveProposal (no I/O to await in v1).
 */
export function denyProposal(id: string, approver: string): Promise<RemediationProposal> {
  const proposal = requireOpenProposal(id);
  const decided: RemediationProposal = {
    ...proposal,
    status: 'denied',
    decidedBy: approver,
    decidedAt: new Date().toISOString(),
  };
  getRemediationProposalStore().put(decided);

  getLogger().info(
    { changeRequestId: proposal.changeRequestId, proposalId: id, kind: proposal.kind, approver },
    'operator.proposal.denied',
  );
  return Promise.resolve(decided);
}
