// Single boot-time call for Phase 6's realtime layer. Composes the
// Socket.io server, the broadcaster adapter, and registers the port — so
// index.ts wires a handle, not three concerns. Caller closes io during
// shutdown.
//
// Phase 3 (interactive SDK session) — also stands up the agent-session bridge on
// the SAME Socket.io server: a transport seam over io + the bridge that relays a
// ticket's AgentSession events to its room and routes inbound steering back into
// the orchestrator. The bridge is returned so the HTTP start handler can attach
// a relay once a session opens.

import type { Server as HttpServer } from 'node:http';

import type { Server as SocketIOServer } from 'socket.io';

import { getAgentSessionLog } from '../../../../agent-execution/core/ports/AgentSessionLog.port.js';
import { getAgentSessionService } from '../../../../agent-execution/core/ports/AgentSessionService.port.js';
import { registerConversationRoom } from '../../../../agent-execution/core/ports/ConversationRoom.port.js';
import { findSessionEventRelay } from '../../../../agent-execution/core/ports/SessionEventRelay.port.js';
import {
  AgentSessionBridge,
  registerAgentSessionBridge,
  roomForTicket,
} from '../../../../agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { createTicketJoinAuthorizer } from '../../../../agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { findHostedSessions } from '../../../../agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { getLogger } from '../../../../logger.js';
import { getFlightRecorder } from '../../../../platform/core/ports/FlightRecorder.port.js';
import { registerRealtimeBroadcaster } from '../../../core/ports/RealtimeBroadcaster.port.js';
import { RecipientAccess } from './room-access.js';
import { SocketIOAgentSessionTransport } from './SocketIOAgentSessionTransport.js';

import { SocketIORealtimeBroadcaster } from './SocketIORealtimeBroadcaster.js';
import { createSocketIOServer, type SocketIOPing } from './SocketIOServer.js';
import type { SocketAuthVerifier } from './socketAuthMiddleware.js';

export interface RealtimeHandle {
  io: SocketIOServer;
  bridge: AgentSessionBridge;
  close(): Promise<void>;
}

export function setupRealtime(args: {
  httpServer: HttpServer;
  verifier: SocketAuthVerifier;
  // Socket.io's heartbeat, as read at boot (settings-registry 6.2).
  ping: SocketIOPing;
}): RealtimeHandle {
  const recipients = new RecipientAccess({
    prefix: roomForTicket(''),
    check: createTicketJoinAuthorizer(),
  });
  const { io } = createSocketIOServer(args.httpServer, args.verifier, args.ping, recipients);
  registerRealtimeBroadcaster(new SocketIORealtimeBroadcaster(io, recipients));

  // Phase 3 — the interactive-session bridge over the shared io instance.
  // Phase 5a — the join is authorized (parity with the HTTP routes) via the
  // recipient check before any socket may join a ticket room.
  const transport = new SocketIOAgentSessionTransport(io, recipients);
  transport.install();
  // The idle reclaim lives in the session service (wired in wiring.ts with
  // `sessions.idleTimeoutMs`, read at boot); the bridge subscribes to its parks.
  // The bridge hands the transport its tail provider in its constructor; the
  // tail comes from the persisted log, not a buffer.
  //
  // Chunk 4b — the bridge relays the process's session host, so a feature's
  // session reaches its room exactly as a CR ticket's does; the host attaches
  // a feature's session to it on open. With no host wired (a test harness),
  // the ticket orchestrator is the source, as before.
  const hosted = findHostedSessions();
  const bridge = new AgentSessionBridge(
    hosted ?? getAgentSessionService(),
    transport,
    // Pass the factory, NOT getLogger() — the bridge calls it inside each
    // correlation frame so logs carry the live id (not the boot-time empty one).
    getLogger,
    getAgentSessionLog(),
    // B3 — breadcrumbs from the relay/inbound path land here; flushed to Loki
    // only on a terminal error / idle reclaim.
    getFlightRecorder(),
  );
  registerAgentSessionBridge(bridge);
  hosted?.attachRelay(bridge);
  // The base conversation's room (_plans/mvp-rework/02-base-conversation.md, A3): a re-opened
  // ticket attaches its relay, a closed conversation ends its room, through the core port.
  registerConversationRoom(bridge);

  // A headless run's thread (04-join-any-session): the worker logged each event and published it;
  // here it reaches the key's room. The row is stored either way: a viewer that missed one reads
  // the tail again on the gap.
  const unsubscribe = findSessionEventRelay()?.subscribe((event) => {
    transport.emit(roomForTicket(event.ticketId), event);
  });

  const close = (): Promise<void> =>
    new Promise<void>((resolve) => {
      unsubscribe?.();
      void io.close(() => {
        resolve();
      });
    });

  return { io, bridge, close };
}
