// Phase 5a — the default join authorizer (createTicketJoinAuthorizer). This is
// the ONE place that knows the socket-join authz rules, so it carries its own
// focused spec, run against a registered FakeInteractiveTicketService over an
// in-memory store (port registry + fakes — no live socket, no DB). Asserts the
// four decision branches:
//   - present principal + a pending interactive ticket → { ok: true };
//   - missing principal → deny (rule 1), without even loading the ticket;
//   - unknown ticket (findById → null) → deny (rule 2);
//   - ticket exists but is not pending, or not interactive → deny (rule 2).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerInteractiveTicketService,
  resetInteractiveTicketService,
} from '../../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import { createTicketJoinAuthorizer } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { FakeInteractiveTicketService } from '../../../src/shared/core/ports/__fakes__/FakeInteractiveTicketService.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const TICKET = 'ticket-1';
const USER = { sub: 'user-1' };

let store: InMemoryStore;

function seedTicket(overrides: Partial<InteractiveTicketRow> = {}): void {
  const now = new Date();
  const row: InteractiveTicketRow = {
    id: TICKET,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'design',
    activityRecordId: 'record-1',
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'demo',
    repositoryId: 'repo-1',
    worktreePath: '/data/wt/cr-1',
    branch: 'feature/cr-1-design-the-thing',
    promptSeed: 'Design the thing.',
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: now,
    resolvedAt: null,
    resolvedByUserId: null,
    stepKey: 'step-1/cycle-1',
    ...overrides,
  };
  store.interactiveTickets.set(row.id, row);
}

describe('createTicketJoinAuthorizer (Phase 5a)', () => {
  beforeEach(() => {
    store = createInMemoryStore();
    registerInteractiveTicketService(new FakeInteractiveTicketService(store));
  });

  afterEach(() => {
    resetInteractiveTicketService();
  });

  it('approves a present principal joining a pending interactive ticket', async () => {
    seedTicket();
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: TICKET, user: USER, moment: 'join' })).resolves.toEqual({
      ok: true,
    });
  });

  it('denies when the socket has no principal (rule 1)', async () => {
    seedTicket();
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: TICKET, user: undefined, moment: 'join' })).resolves.toEqual(
      {
        ok: false,
        reason: 'unauthorized',
      },
    );
  });

  it('denies when the ticket is unknown (findById → null)', async () => {
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: 'nope', user: USER, moment: 'join' })).resolves.toEqual({
      ok: false,
      reason: 'ticket is not a pending hosted-session ticket',
    });
  });

  it('denies when the ticket exists but is not pending', async () => {
    seedTicket({ status: 'resolved' });
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: TICKET, user: USER, moment: 'join' })).resolves.toEqual({
      ok: false,
      reason: 'ticket is not a pending hosted-session ticket',
    });
  });

  it('delivers a resolved ticket’s last events to a member, and nothing of an unknown or unhosted ticket', async () => {
    seedTicket({ status: 'resolved' });
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: TICKET, user: USER, moment: 'delivery' })).resolves.toEqual({
      ok: true,
    });
    await expect(
      authorize({ ticketId: 'nope', user: USER, moment: 'delivery' }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      authorize({ ticketId: TICKET, user: undefined, moment: 'delivery' }),
    ).resolves.toMatchObject({ ok: false });
    seedTicket({ kind: 'human', status: 'resolved' });
    await expect(
      authorize({ ticketId: TICKET, user: USER, moment: 'delivery' }),
    ).resolves.toMatchObject({ ok: false });
  });

  it('denies when the ticket exists but is not interactive', async () => {
    seedTicket({ kind: 'human' });
    const authorize = createTicketJoinAuthorizer();

    await expect(authorize({ ticketId: TICKET, user: USER, moment: 'join' })).resolves.toEqual({
      ok: false,
      reason: 'ticket is not a pending hosted-session ticket',
    });
  });
});
