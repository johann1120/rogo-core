// The next-actions audit adapter (_docs/features/next-actions.md): one `next_action.acted` or
// `next_action.refused` line per act, with the agent's context when an agent asked. The subject's
// own line (`cr.control_requested`) is its operation's, written there.

import type { ActionAudit, NextActionAuditEntry } from '../../../shared/core/next-actions/ports.js';
import { agentField } from '../../core/audit/action.js';
import { emitAudit } from '../../core/ports/AuditEmitter.port.js';

// The line's subject: the change request, when the subject is one's.
function auditSubjectOf(entry: NextActionAuditEntry): { changeRequestId?: string } {
  const id = entry.auditSubject.changeRequestId;
  return id === undefined ? {} : { changeRequestId: id };
}

function head(entry: NextActionAuditEntry) {
  return { subject: entry.subject, kind: entry.kind, by: entry.caller.by };
}

export const nextActionAudit: ActionAudit = {
  acted(entry) {
    emitAudit({
      type: 'next_action.acted',
      subject: auditSubjectOf(entry),
      payload: { ...head(entry), ...agentField(entry.audit, 'done') },
    });
  },
  refused(entry) {
    emitAudit({
      type: 'next_action.refused',
      subject: auditSubjectOf(entry),
      payload: {
        ...head(entry),
        code: entry.code,
        reason: entry.reason,
        ...agentField(entry.audit, 'refused'),
      },
    });
  },
};
