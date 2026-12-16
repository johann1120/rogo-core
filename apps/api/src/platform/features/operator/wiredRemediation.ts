// K2 — the real remediation catalog. Implements IRemediation by reusing existing,
// already-tested seams rather than reaching into Temporal/the session service
// directly: `redrive_workflow` sends the CR the `resume` control signal (the same
// path the UI's Resume button uses), `restart_session` interrupts + tears down a
// hung interactive session so its ticket stays pending + re-openable. Both are
// non-destructive. Any error becomes a failed outcome (never throws) so the
// Operator records it on the proposal.

import { getAgentSessionService } from '../../../agent-execution/core/ports/AgentSessionService.port.js';
import { sendControlSignal } from '../../../change-requests/features/control.js';
import type { RemediationAction, RemediationOutcome } from '../../core/domain/remediation.js';
import type { IRemediation } from '../../core/ports/Remediation.port.js';

export class WiredRemediation implements IRemediation {
  async apply(action: RemediationAction): Promise<RemediationOutcome> {
    try {
      if (action.kind === 'redrive_workflow') {
        await sendControlSignal(action.changeRequestId, 'resume');
        return { ok: true, detail: `sent resume signal to CR ${action.changeRequestId}` };
      }
      // Only 'restart_session' remains (the union is exhaustive).
      if (action.ticketId === undefined) {
        return { ok: false, detail: 'restart_session requires a ticketId' };
      }
      const sessions = getAgentSessionService();
      await sessions.interrupt(action.ticketId);
      await sessions.cancel(action.ticketId);
      return { ok: true, detail: `interrupted + reset session for ticket ${action.ticketId}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }
}
