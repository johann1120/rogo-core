// A person acting through a model (_plans/mvp-rework/11-rogo-toolsets.md, R2): the recorded id of
// each form round-trips through `actorId` / `actorFromId`, a sub may hold a colon or a pipe, a
// person's and a System's ids are read as before, a malformed `via:` id is never guessed into a via
// actor, a page names one "<person> via chat", and an act's audit context carries `via` onto the
// fact.

import { describe, expect, it } from 'vitest';

import { agentActionFact } from '../../../src/platform/core/audit/action.js';
import type { ActionAuditContext } from '../../../src/shared/core/domain/action-audit.js';
import {
  actorFromId,
  actorId,
  actorName,
  DISPATCHER,
  type PersonViaConversation,
  type PersonViaEditor,
  person,
} from '../../../src/shared/core/domain/actor.js';

const CONVERSATION = '0199f0ae-5f6a-7b7c-8d80-9e0f1a2b3c4d';

function viaConversation(sub: string): PersonViaConversation {
  return {
    kind: 'person_via_model',
    way: 'conversation',
    sub,
    conversationId: CONVERSATION,
    model: 'claude-sonnet-5-5',
    customerId: '00000000-0000-4000-8000-0000000000c1',
  };
}

function viaEditor(sub: string, client: PersonViaEditor['client']): PersonViaEditor {
  return { kind: 'person_via_model', way: 'editor', sub, client };
}

describe('actorId / actorFromId for a person through a model', () => {
  it('a conversation form is via:<conversationId>:<sub>, read back with no model or customer', () => {
    const id = actorId(viaConversation('auth0|ada'));
    expect(id).toBe(`via:${CONVERSATION}:auth0|ada`);
    expect(actorFromId(id)).toEqual({
      kind: 'person_via_model',
      way: 'conversation',
      sub: 'auth0|ada',
      conversationId: CONVERSATION,
      model: null,
      customerId: null,
    });
  });

  it('an editor form is via:editor:<client>:<sub>, for each client', () => {
    for (const client of ['claude_code', 'codex'] as const) {
      const id = actorId(viaEditor('ada@example.com', client));
      expect(id).toBe(`via:editor:${client}:ada@example.com`);
      expect(actorFromId(id)).toEqual(viaEditor('ada@example.com', client));
    }
  });

  it('a sub holding a colon or a pipe survives both forms', () => {
    for (const sub of ['oidc:tenant:ada', 'auth0|ada', 'a:b|c:d']) {
      expect(actorFromId(actorId(viaConversation(sub)))).toMatchObject({ sub });
      expect(actorFromId(actorId(viaEditor(sub, 'codex')))).toMatchObject({ sub });
    }
  });

  it('a person and a System read as before', () => {
    expect(actorFromId('ada@example.com')).toEqual(person('ada@example.com'));
    expect(actorFromId('auth0|ada')).toEqual(person('auth0|ada'));
    expect(actorFromId('system:dispatcher')).toBe(DISPATCHER);
    expect(actorFromId('system:ops-bot')).toEqual({
      kind: 'system',
      systemId: 'ops-bot',
      name: 'ops-bot',
      customerId: null,
    });
    expect(actorId(person('ada@example.com'))).toBe('ada@example.com');
    expect(actorId(DISPATCHER)).toBe('system:dispatcher');
  });

  it('a malformed via: id is never read as a via actor', () => {
    for (const id of [
      'via:',
      'via:not-a-uuid:ada',
      `via:${CONVERSATION}`,
      `via:${CONVERSATION}:`,
      `via:${CONVERSATION}ada`,
      'via:editor:vim:ada',
      'via:editor:codex',
      'via:editor:codex:',
    ]) {
      expect(actorFromId(id).kind, id).toBe('person');
    }
  });
});

describe('actorName', () => {
  it('names a person by sub, a System by name, a person through a model "<person> via …"', () => {
    expect(actorName(person('ada@example.com'))).toBe('ada@example.com');
    expect(actorName(DISPATCHER)).toBe('Dispatcher');
    expect(actorName(viaConversation('ada@example.com'))).toBe('ada@example.com via chat');
    expect(actorName(actorFromId(`via:${CONVERSATION}:ada@example.com`))).toBe(
      'ada@example.com via chat',
    );
    expect(actorName(viaEditor('ada@example.com', 'claude_code'))).toBe(
      'ada@example.com via Claude Code',
    );
  });
});

describe('the act audit context', () => {
  const CONTEXT: ActionAuditContext = {
    tool: 'retry_step',
    decision: 'approval',
    reason: 'The person asked.',
    requestedBy: `via:${CONVERSATION}:auth0|ada`,
    approvedBy: 'auth0|ada',
    requestId: '0199f0af-6a7b-7c8d-9e90-0f1a2b3c4d5e',
    executionId: '0199f0b0-7b8c-7d9e-8fa0-1a2b3c4d5e6f',
  };

  it('carries via onto the fact', () => {
    const fact = agentActionFact(
      { ...CONTEXT, via: { conversationId: CONVERSATION, model: 'claude-sonnet-5-5' } },
      'done',
    );
    expect(fact.requestedBy).toBe(`via:${CONVERSATION}:auth0|ada`);
    expect(fact.via).toEqual({ conversationId: CONVERSATION, model: 'claude-sonnet-5-5' });
  });

  it('writes no via for a context without one', () => {
    const fact = agentActionFact({ ...CONTEXT, requestedBy: 'system:ops-bot' }, 'done');
    expect('via' in fact).toBe(false);
  });
});
