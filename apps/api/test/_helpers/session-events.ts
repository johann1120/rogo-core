// Builders for `SessionEventBody` — what a session emits and what a scripted
// FakeAgentSessionRunner replays (`_plans/agent-session`, Phase A).
//
// The union carries an `actor` literal per variant on purpose (an owner event
// cannot be emitted as the agent), which makes hand-writing one in a spec
// noisy. These builders keep the specs about WHAT happened.

import type { SessionEventBody } from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';

export const sessionEvent = {
  started: (providerSessionId: string): SessionEventBody => ({
    kind: 'session.status',
    actor: 'system',
    status: 'started',
    providerSessionId,
  }),

  status: (
    status: 'thinking' | 'streaming' | 'waiting_owner' | 'idle' | 'paused' | 'resumed',
  ): SessionEventBody => ({ kind: 'session.status', actor: 'system', status }),

  ended: (): SessionEventBody => ({ kind: 'session.status', actor: 'system', status: 'ended' }),

  errored: (reason: string): SessionEventBody => ({
    kind: 'session.status',
    actor: 'system',
    status: 'error',
    reason,
  }),

  text: (text: string, refId = 'a1'): SessionEventBody => ({
    kind: 'agent.text',
    actor: 'agent',
    refId,
    text,
    state: 'done',
  }),

  delta: (delta: string, refId = 'a1'): SessionEventBody => ({
    kind: 'agent.text.delta',
    actor: 'agent',
    refId,
    delta,
    transient: true,
  }),

  toolStarted: (
    refId: string,
    toolName: string,
    label = toolName,
    category: 'read' | 'search' | 'write' | 'exec' | 'subagent' = 'exec',
  ): SessionEventBody => ({
    kind: 'tool.started',
    actor: 'agent',
    refId,
    toolName,
    category,
    label,
  }),

  toolEnded: (refId: string, summary: string): SessionEventBody => ({
    kind: 'tool.ended',
    actor: 'agent',
    refId,
    outcome: 'ok',
    summary,
  }),

  permissionRequested: (
    refId: string,
    toolName: string,
    input: Record<string, unknown> = {},
  ): SessionEventBody => ({
    kind: 'permission.requested',
    actor: 'agent',
    refId,
    toolName,
    input,
    status: 'pending',
  }),

  permissionDecided: (refId: string, decision: 'allow' | 'deny'): SessionEventBody => ({
    kind: 'permission.decided',
    actor: 'agent',
    refId,
    decision,
  }),

  questions: (
    refId: string,
    questions: Record<string, unknown>[],
    status: 'asked' | 'partially_answered' | 'answered' | 'dismissed' = 'asked',
  ): SessionEventBody => ({ kind: 'agent.questions', actor: 'agent', refId, questions, status }),

  decision: (
    refId: string,
    decision: Record<string, unknown>,
    total: number,
  ): SessionEventBody => ({
    kind: 'decision.recorded',
    actor: 'agent',
    refId,
    decision,
    total,
  }),

  deliverable: (deliverableType: string, version: number): SessionEventBody => ({
    kind: 'deliverable.submitted',
    actor: 'agent',
    refId: `${deliverableType}-v${String(version)}`,
    deliverableType,
    version,
  }),
};

// Stamp a body into the full wire shape a viewer receives, for specs that
// assert on what the transport emitted rather than on what a session produced.
export function stamped(
  body: SessionEventBody,
  overrides: { seq?: number; ticketId?: string; turnId?: string; id?: string } = {},
): Record<string, unknown> {
  return {
    ...body,
    id: overrides.id ?? 'evt-1',
    seq: overrides.seq ?? 1,
    ticketId: overrides.ticketId ?? 'ticket-1',
    turnId: overrides.turnId ?? 't0',
    ts: '2026-08-26T00:00:00.000Z',
  };
}
