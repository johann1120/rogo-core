// An agent's act on the record (rogo-mvp `_plans/change-request-agent-interface.md` 2.7, 0.10.0):
// the `agent` context is optional on the facts an act writes — a line without it parses as
// before, a line with it carries it whole, a malformed one is refused — and at its caps it keeps
// the line within the budget.

import { describe, expect, it } from 'vitest';

import {
  type AgentAction,
  AUDIT_LINE_MAX_BYTES,
  type AuditEventInput,
  agentActionSchema,
  MODEL_TEXT_MAX,
  PERSON_TEXT_MAX,
  parseAuditEvent,
  SCHEMA_VERSION,
} from '../src/index.js';

const ID = '8b1e2f3a-4c5d-4e6f-9a7b-8c9d0e1f2a3b';

const AGENT: AgentAction = {
  tool: 'redo_from_step',
  decision: 'approval',
  reason: 'The design missed the ledger constraint.',
  requestedBy: 'system:ops-bot',
  approvedBy: 'auth0|ada',
  requestId: ID,
  executionId: ID,
  outcome: 'done',
};

function line(input: AuditEventInput): string {
  return JSON.stringify({
    level: 30,
    time: '2026-10-15T10:00:00.000Z',
    service: 'rogo-api',
    kind: 'audit',
    schemaVersion: SCHEMA_VERSION,
    eventId: ID,
    type: input.type,
    occurredAt: '2026-10-15T10:00:00.000Z',
    subject: input.subject,
    correlationId: `corr_${ID}`,
    source: { service: 'rogo-api', process: 'api', deploySha: '45acc3c', stack: 'rogo-develop' },
    payload: input.payload,
    msg: `audit ${input.type}`,
  });
}

const CONTROL = (agent?: unknown): AuditEventInput =>
  ({
    type: 'cr.control_requested',
    subject: { changeRequestId: ID },
    payload: { action: 'cancel', by: 'system:ops-bot', ...(agent !== undefined && { agent }) },
  }) as AuditEventInput;

describe('the agent context', () => {
  it('is optional: a control line without it parses, and has none', () => {
    const parsed = parseAuditEvent(line(CONTROL()));
    expect(parsed.ok && parsed.event.payload).toEqual({ action: 'cancel', by: 'system:ops-bot' });
  });

  it('rides on a control, a redo and a reconcile line whole', () => {
    const inputs: AuditEventInput[] = [
      CONTROL(AGENT),
      {
        type: 'cr.redo_requested',
        subject: { changeRequestId: ID },
        payload: {
          redoNumber: 1,
          stepIndex: 2,
          stepKey: 'default-cr-2--',
          label: 'Solution design',
          updateBase: false,
          by: 'system:ops-bot',
          instructionsChars: 0,
          agent: AGENT,
        },
      },
      {
        type: 'cr.reconcile_requested',
        subject: { changeRequestId: ID },
        payload: { by: 'system:ops-bot', sync: false, scanned: 2, done: 1, agent: AGENT },
      },
    ];
    for (const input of inputs) {
      const parsed = parseAuditEvent(line(input));
      expect(parsed.ok, input.type).toBe(true);
      expect(parsed.ok && (parsed.event.payload as { agent?: unknown }).agent, input.type).toEqual(
        AGENT,
      );
    }
  });

  it('an act alone names no approver and no request', () => {
    const alone = { ...AGENT, decision: 'alone', approvedBy: null, requestId: null };
    expect(agentActionSchema.safeParse(alone).success).toBe(true);
  });

  it('refuses an unknown decision or outcome, a missing field and an over-long reason', () => {
    expect(agentActionSchema.safeParse({ ...AGENT, decision: 'maybe' }).success).toBe(false);
    expect(agentActionSchema.safeParse({ ...AGENT, outcome: 'sent' }).success).toBe(false);
    const withoutExecution: Partial<AgentAction> = { ...AGENT };
    delete withoutExecution.executionId;
    expect(agentActionSchema.safeParse(withoutExecution).success).toBe(false);
    const long = { ...AGENT, reason: 'x'.repeat(MODEL_TEXT_MAX + 1) };
    expect(agentActionSchema.safeParse(long).success).toBe(false);
    expect(parseAuditEvent(line(CONTROL({ ...AGENT, tool: '' }))).ok).toBe(false);
  });

  // 0.17.0 — a person acting through a model (rogo-mvp `_plans/mvp-rework/11-rogo-toolsets.md`).
  it('carries a person through a model: each via form parses whole, and a line without one as before', () => {
    const viaConversation: AgentAction = {
      ...AGENT,
      requestedBy: `via:${ID}:auth0|ada`,
      via: { conversationId: ID, model: 'claude-sonnet-5-5' },
    };
    const viaEditor: AgentAction = {
      ...AGENT,
      requestedBy: 'via:editor:codex:auth0|ada',
      via: { editor: 'codex' },
    };
    const unknownModel: AgentAction = {
      ...viaConversation,
      via: { conversationId: ID, model: null },
    };
    for (const agent of [viaConversation, viaEditor, unknownModel]) {
      const parsed = parseAuditEvent(line(CONTROL(agent)));
      expect(parsed.ok).toBe(true);
      expect(parsed.ok && (parsed.event.payload as { agent?: unknown }).agent).toEqual(agent);
    }
    expect(agentActionSchema.safeParse(AGENT).success).toBe(true);
    expect('via' in AGENT).toBe(false);
  });

  it('refuses a malformed via: an unknown editor, an empty conversation, both forms at once', () => {
    expect(agentActionSchema.safeParse({ ...AGENT, via: { editor: 'vim' } }).success).toBe(false);
    expect(
      agentActionSchema.safeParse({ ...AGENT, via: { conversationId: '', model: null } }).success,
    ).toBe(false);
    expect(agentActionSchema.safeParse({ ...AGENT, via: { model: 'm' } }).success).toBe(false);
    expect(parseAuditEvent(line(CONTROL({ ...AGENT, via: 'chat' }))).ok).toBe(false);
  });

  it('at its caps keeps a redo line within the budget', () => {
    const capped: AgentAction = {
      ...AGENT,
      tool: 't'.repeat(64),
      reason: 'r'.repeat(MODEL_TEXT_MAX),
    };
    const input: AuditEventInput = {
      type: 'cr.redo_requested',
      subject: { changeRequestId: ID, phaseId: ID },
      payload: {
        redoNumber: 1,
        stepIndex: 2,
        stepKey: 'phase-*--default-phase-0--',
        label: 'The implementation',
        updateBase: true,
        by: 'system:ops-bot',
        instructions: 'i'.repeat(PERSON_TEXT_MAX),
        instructionsChars: PERSON_TEXT_MAX,
        agent: capped,
      },
    };
    const text = line(input);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(AUDIT_LINE_MAX_BYTES);
    expect(parseAuditEvent(text).ok).toBe(true);
  });
});
