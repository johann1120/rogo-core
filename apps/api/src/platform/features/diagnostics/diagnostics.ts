// D4 — the rich `what is the system doing right now` read model, beyond
// /health's up/down ping. Assembled from in-memory state the bridge + the
// orchestrator ALREADY track (their attached / idleTimers / backlogs Maps and
// the session registry) plus the open-interactive-ticket rows — no metrics
// backend. Answers the incident's "is ticket X actually attached and relaying?"
// and "are we near the session concurrency cap?".

import { getAgentSessionService } from '../../../agent-execution/core/ports/AgentSessionService.port.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  type AgentSessionInspection,
  getAgentSessionBridge,
} from '../../../agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { env } from '../../../env.js';

export interface OpenTicketDiagnostic {
  ticketId: string;
  crId: string;
  activityType: string;
  status: string;
  correlationId: string;
  createdAt: string;
}

export interface DiagnosticsReport {
  generatedAt: string;
  sessions: {
    // Live sessions in the orchestrator registry.
    active: number;
    // Per-process concurrency cap (env-injected at the orchestrator too).
    cap: number;
    headroom: number;
    // Per-attached-ticket relay state from the bridge (empty when no bridge is
    // wired, e.g. route-only test harnesses).
    attached: AgentSessionInspection[];
  };
  openInteractiveTickets: OpenTicketDiagnostic[];
}

export async function buildDiagnosticsReport(): Promise<DiagnosticsReport> {
  const active = getAgentSessionService().enumerate().length;
  const cap = env.AGENT_SESSION_MAX_CONCURRENT;
  const attached = getAgentSessionBridge()?.inspect() ?? [];

  // All pending hosted-session tickets — the reconciler's pending query,
  // narrowed to the kind this report is about (`auto_session`; a
  // `user_session` has no session Rogo holds).
  const pending = await getInteractiveTicketService().listPending();
  const openTickets = pending.filter((t) => t.kind === 'auto_session');

  return {
    generatedAt: new Date().toISOString(),
    sessions: {
      active,
      cap,
      headroom: Math.max(0, cap - active),
      attached,
    },
    openInteractiveTickets: openTickets.map((t) => ({
      ticketId: t.id,
      crId: t.changeRequestId,
      activityType: t.activityType,
      status: t.status,
      correlationId: t.correlationId,
      createdAt: t.createdAt.toISOString(),
    })),
  };
}
