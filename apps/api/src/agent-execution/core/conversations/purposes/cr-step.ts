// `cr_step` (_plans/mvp-rework/02-base-conversation.md, "Ports, adapters, wiring"): the
// conversation of a CR step's hosted session — an `auto_session` ticket's. Its key is the ticket
// id (no prefix) and it has no row: the purpose answers from the ticket, open while the ticket is
// a pending `auto_session` (the join rule's own test). Access is 12's rules (`ConversationAccess`). A message is
// the turn, words in, words out.
//
// A message or a complete answer set to a parked step re-opens it: `startForTicket` with the
// message as its first prompt and the options the ticket was first started with (a rig run's
// `bypassPermissions` and `extraInstructions`), then the relay is attached to the room as the start
// route does — through `ConversationRoom`, since the relay is infrastructure. End = submit only:
// cancel ends the session and leaves the ticket pending, so the conversation stays open and the next
// message opens a fresh session.

import { getSubjectCustomers } from '../../../../platform/core/ports/SubjectCustomers.port.js';
import { getAgentSessionService } from '../../ports/AgentSessionService.port.js';
import type {
  ConversationPurpose,
  PurposeAccess,
  ToolRef,
} from '../../ports/ConversationPurposes.port.js';
import { findConversationRoom } from '../../ports/ConversationRoom.port.js';
import type { ConversationView } from '../../ports/Conversations.port.js';
import { getInteractiveTicketService } from '../../ports/InteractiveTicketService.port.js';
import { getSessionHost } from '../../ports/SessionHost.port.js';

export const CR_STEP_PURPOSE_ID = 'cr_step';

// 12's purpose rules (A2): a person who may process CRs writes; a viewer of CRs reads and joins
// (the room is joined while the ticket is a pending `auto_session` — the ticket join's own test).
// The view names no customer; the ticket's CR does.
export const CR_STEP_ACCESS: PurposeAccess = {
  open: 'cr.process',
  read: 'cr.view',
  write: 'cr.process',
  join: 'cr.view',
  others: null,
  placeOf: async (conv) => {
    const subjects = getSubjectCustomers();
    return subjects.resolves('ticketId') ? subjects.placeOf('ticketId', conv.id) : null;
  },
};

// The Rogo tools a CR step's hosted session reads through (11, "Offered by" S): its CR's story,
// changes, documents, events and logs, and whether Rogo can work. No act: a doer would decide its
// own ticket.
export const CR_STEP_TOOLSETS: readonly ToolRef[] = [
  ...['explain_cr', 'cr_changes', 'cr_documents', 'cr_events', 'cr_logs'].map((tool) => ({
    toolset: 'rogo-cr',
    tool,
  })),
  { toolset: 'rogo-ops', tool: 'system_status' },
];

export const crStepPurpose: ConversationPurpose = {
  id: CR_STEP_PURPOSE_ID,
  keyPrefix: null,

  async find(id: string): Promise<ConversationView | null> {
    const ticket = await getInteractiveTicketService().findById(id);
    if (ticket === null) return null;
    return {
      id: ticket.id,
      purpose: CR_STEP_PURPOSE_ID,
      type: null,
      ref: null,
      customerId: null,
      openedBy: null,
      state: ticket.status === 'pending' && ticket.kind === 'auto_session' ? 'open' : 'closed',
      sessionKey: ticket.id,
      live: getSessionHost().isOpen(ticket.id),
    };
  },

  access: CR_STEP_ACCESS,

  toolsets: () => CR_STEP_TOOLSETS,

  turnText: (_conv, input) => Promise.resolve(input.text),

  async reopen(conv: ConversationView, firstMessage: string): Promise<void> {
    const ticket = await getInteractiveTicketService().findById(conv.id);
    if (ticket === null) throw new Error(`no ticket ${conv.id}`);
    await getAgentSessionService().startForTicket(ticket.id, {
      ...ticket.startOptions,
      firstMessage,
    });
    findConversationRoom()?.attach(ticket.id, ticket.correlationId);
  },
};
