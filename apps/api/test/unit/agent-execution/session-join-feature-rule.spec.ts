// A feature's session room is joined by the feature's own rule
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b). The key
// is `<feature>:<id>`; the rule is handed the id and the principal, and a
// feature that registered no rule admits nobody. A ticket's key still goes
// to the ticket rule (agent-session-join-authorizer.spec.ts).

import { afterEach, describe, expect, it } from 'vitest';

import { featureSessionKey } from '../../../src/agent-execution/core/domain/session-key.js';
import {
  registerSessionJoinRule,
  resetSessionJoinRules,
} from '../../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import { createTicketJoinAuthorizer } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';

const USER = { sub: 'user-1' };

describe("the join authorizer on a feature's key", () => {
  afterEach(() => {
    resetSessionJoinRules();
  });

  it("asks the feature's rule with the id and the principal", async () => {
    const asked: { id: string; sub: string }[] = [];
    registerSessionJoinRule('cr-intake', ({ id, principal }) => {
      asked.push({ id, sub: principal.sub });
      return Promise.resolve(id === 'open-1' ? { ok: true } : { ok: false, reason: 'closed' });
    });
    const authorize = createTicketJoinAuthorizer();

    expect(
      await authorize({
        ticketId: featureSessionKey('cr-intake', 'open-1'),
        user: USER,
        moment: 'join',
      }),
    ).toEqual({
      ok: true,
    });
    expect(
      await authorize({
        ticketId: featureSessionKey('cr-intake', 'done-1'),
        user: USER,
        moment: 'join',
      }),
    ).toEqual({
      ok: false,
      reason: 'closed',
    });
    expect(asked).toEqual([
      { id: 'open-1', sub: 'user-1' },
      { id: 'done-1', sub: 'user-1' },
    ]);
  });

  it('refuses a key whose feature registered no rule', async () => {
    const authorize = createTicketJoinAuthorizer();

    expect(
      await authorize({ ticketId: featureSessionKey('nobody', 'x'), user: USER, moment: 'join' }),
    ).toEqual({
      ok: false,
      reason: 'unknown session',
    });
  });

  it('refuses an unauthenticated socket before asking any rule', async () => {
    let asked = false;
    registerSessionJoinRule('cr-intake', () => {
      asked = true;
      return Promise.resolve({ ok: true });
    });
    const authorize = createTicketJoinAuthorizer();

    expect(
      await authorize({
        ticketId: featureSessionKey('cr-intake', 'open-1'),
        user: undefined,
        moment: 'join',
      }),
    ).toEqual({ ok: false, reason: 'unauthorized' });
    expect(asked).toBe(false);
  });
});
