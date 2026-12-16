// An agent's act on a work item, on the record (_plans/work-tracking-agent-interface.md 3.2, the
// action-audit context of _plans/change-request-agent-interface.md 2.7).
//
// The work item services write no audit line of their own: a person's edit, status change, link
// or order is recorded on the work item and its chain, and a person's call through the routes
// writes nothing here. An agent's act does: each service that takes an `ActionAuditContext` as its
// optional last argument (or `audit` in its options) writes the act's one line once the write took
// effect — `agent.action_taken`, with the tool, the decision, the reason, the System that asked,
// the person who approved, the request and execution ids, and the outcome `done`. A write that is
// refused or fails writes nothing here; the act tool's mechanism records that outcome. Since the
// service wrote the line, the mechanism writes no second one (`audited: true`): one act, one line.
//
// What it acted on is the work item; a change request's start without a work item is the change
// request. A write that touches a change request (a link, an order, a start) also names it in the
// line's subject, so `pnpm logs audit <changeRequestId>` shows it with the change request's own.

import { agentActionFact } from '../../../platform/core/audit/action.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';

export interface AgentActSubject {
  kind: 'work_item' | 'change_request';
  id: string;
  // The change request the write touched, when it touched one.
  changeRequestId?: string;
}

// Nothing without a context: a person's call writes exactly what it wrote before.
export function auditAgentAct(
  audit: ActionAuditContext | undefined,
  subject: AgentActSubject,
): void {
  if (audit === undefined) return;
  const changeRequestId =
    subject.changeRequestId ?? (subject.kind === 'change_request' ? subject.id : undefined);
  emitAudit({
    type: 'agent.action_taken',
    subject: changeRequestId === undefined ? {} : { changeRequestId },
    payload: {
      tool: audit.tool,
      subject: { kind: subject.kind, id: subject.id },
      agent: agentActionFact(audit, 'done'),
    },
  });
}
