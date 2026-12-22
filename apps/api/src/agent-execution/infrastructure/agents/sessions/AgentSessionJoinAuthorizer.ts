// Phase 5a — the authorization seam for the agent-session Socket.IO join. The
// transport is a thin delivery layer (DIP); it MUST NOT know the authz rules.
// They live here, in one injected, unit-testable function, so the socket join
// reaches parity with the HTTP routes' posture:
//   (1) the socket carries an authenticated principal (socket.data.user); and
//   (2) the ticket exists AND is a pending interactive ticket.
//
// Who may join beyond that is each purpose's join rule, asked through `ConversationAccess`
// (_plans/mvp-rework/12-authorize-by-permissions.md, A2): a feature's key by the rule the feature
// registered (its open test, then `canJoinRoom`), a ticket's here. Under `EveryoneGrants` that is
// today's posture — any authenticated person — until the authorization grants land.

import { joinDecisionOf } from '../../../core/conversations/access.js';
import { featureOfSessionKey } from '../../../core/domain/session-key.js';
import { findConversationAccess } from '../../../core/ports/ConversationAccess.port.js';
import { getInteractiveTicketService } from '../../../core/ports/InteractiveTicketService.port.js';
import {
  findSessionJoinRule,
  type SessionJoinDecision,
} from '../../../core/ports/SessionJoinRule.port.js';

// The authenticated principal a socket carries (a subset of SocketUser — only
// what authorization needs). Undefined when the auth middleware is
// absent/misconfigured (defense-in-depth: under AUTH_BYPASS it is always set).
export interface AgentSessionPrincipal {
  sub: string;
}

// The decision the transport awaits before joining a socket to a ticket room.
// On deny it carries a human-readable reason the transport surfaces to the
// socket as a terminal `error` event (the Phase 4 reducer renders it).
export type AgentSessionJoinDecision = SessionJoinDecision;

// The injected authorizer the transport calls in its join handler. Async so the
// default implementation can load the ticket via the port.
export type AgentSessionJoinAuthorizer = (input: {
  ticketId: string;
  user: AgentSessionPrincipal | undefined;
  moment: 'join' | 'delivery';
}) => Promise<AgentSessionJoinDecision>;

// The default authorizer: resolves the InteractiveTicketService port and applies
// rules (1) + (2). It is the ONLY place that knows the rules — pure-ish and
// testable against a registered fake ticket service (no live socket, no DB).
async function authorizeTicketJoin(input: {
  ticketId: string;
  user: AgentSessionPrincipal | undefined;
  moment: 'join' | 'delivery';
}): Promise<AgentSessionJoinDecision> {
  // (1) Require an authenticated principal. Under AUTH_BYPASS the socket
  // middleware always attaches a stub, so this only bites if the middleware is
  // absent/misconfigured — defense-in-depth.
  if (!input.user) {
    return { ok: false, reason: 'unauthorized' };
  }

  // A feature's session (`<feature>:<id>`, chunk 4b): the feature's own rule
  // decides, and a feature that registered none admits nobody.
  const feature = featureOfSessionKey(input.ticketId);
  if (feature !== null) {
    const rule = findSessionJoinRule(feature);
    if (rule === undefined) return { ok: false, reason: 'unknown session' };
    return await rule({
      id: input.ticketId.slice(feature.length + 1),
      principal: input.user,
      moment: input.moment,
    });
  }

  // (2) Require a pending interactive ticket — mirrors the orchestrator's
  // startForTicket guard and the resolve route.
  const ticket = await getInteractiveTicketService().findById(input.ticketId);
  if (ticket?.kind !== 'auto_session' || (input.moment === 'join' && ticket.status !== 'pending')) {
    return { ok: false, reason: 'ticket is not a pending hosted-session ticket' };
  }

  // (3) The CR step's join rule (_plans/mvp-rework/12-authorize-by-permissions.md, A2): a viewer of
  // CRs, through `ConversationAccess` — every person under today's `EveryoneGrants`. A process that
  // wires no conversations (an infrastructure spec) keeps rules (1) and (2).
  const decision = await findConversationAccess()?.canJoinRoom(
    { kind: 'person', sub: input.user.sub },
    input.ticketId,
  );
  return decision === undefined ? { ok: true } : joinDecisionOf(decision);
}

// The factory the wiring injects into the transport. Returns the default
// authorizer above (the port is resolved lazily, per-call, so wiring order does
// not matter).
export function createTicketJoinAuthorizer(): AgentSessionJoinAuthorizer {
  return authorizeTicketJoin;
}
