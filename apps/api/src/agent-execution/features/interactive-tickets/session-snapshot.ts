// B4 — interactive-session snapshot + /events read model, the parity twin of the
// CR snapshot.ts. An AI (or a client error report) can ask "what happened in
// this session" without a live socket:
//
//   GET …/tickets/:ticketId/session/snapshot         — current state + cursor
//   GET …/tickets/:ticketId/session/events?since=N   — replay from a cursor
//
// The cursor is the log's `seq` (agent-session Phase A), not a buffer index:
// `since` means "the highest seq you already have", and the same value is what
// a reconnecting socket passes on join. Before the log existed this read the
// bridge's volatile 250-event backlog, so a restart or a detach emptied it.

import { type SessionStatus, sessionEventsQuerySchema } from '@rogo/api-schemas';
import type { Request, Response } from 'express';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAgentSessionLog } from '../../core/ports/AgentSessionLog.port.js';
import type { SessionEvent } from '../../core/ports/AgentSessionRunner.port.js';
import { getAgentSessionService } from '../../core/ports/AgentSessionService.port.js';
import { getAgentSessionBridge } from '../../infrastructure/agents/sessions/AgentSessionBridge.js';

import { requireTicketOnCr } from './interactive-sessions.routes.js';

// How much of the transcript the snapshot folds and an uncursored /events
// page returns. Matches the socket's join tail so a first paint over REST and
// over the socket show the same thing.
const SNAPSHOT_TAIL_LIMIT = 200;

// A pending permission the operator hasn't answered yet (no decision has been
// relayed for its refId).
interface PendingPermission {
  toolUseId: string;
  name: string;
}

// The folded, serializable session state — the server-side equivalent of what
// the web projection derives. Pure projection over the logged events.
export interface SessionStateProjection {
  // Last lifecycle status seen. 'unknown' before the first status event.
  status: 'unknown' | SessionStatus;
  // Name of the most recent tool the agent used (null if none yet).
  lastTool: string | null;
  // permission.requested not yet followed by a permission.decided.
  pendingPermissions: PendingPermission[];
  // Terminal error reason, if the session ended in error.
  error: string | null;
  // Whether a terminal 'ended' status was relayed.
  done: boolean;
  counts: {
    events: number;
    toolUses: number;
    assistantMessages: number;
    permissionRequests: number;
    ownerTurns: number;
  };
}

// Fold the logged events into a single state projection. Pure and exported so
// it is unit-tested in isolation (mirrors the pure-reducer asset the CR side
// already leans on).
export function projectSessionState(events: readonly SessionEvent[]): SessionStateProjection {
  const pending = new Map<string, PendingPermission>();
  let status: SessionStateProjection['status'] = 'unknown';
  let lastTool: string | null = null;
  let error: string | null = null;
  let done = false;
  let toolUses = 0;
  let assistantMessages = 0;
  let permissionRequests = 0;
  let ownerTurns = 0;

  for (const event of events) {
    switch (event.kind) {
      case 'session.status': {
        status = event.status;
        if (event.status === 'ended') done = true;
        if (event.status === 'error') error = event.reason ?? 'session error';
        break;
      }
      case 'permission.requested': {
        permissionRequests += 1;
        pending.set(event.refId, { toolUseId: event.refId, name: event.toolName });
        break;
      }
      case 'permission.decided': {
        pending.delete(event.refId);
        break;
      }
      case 'tool.started': {
        toolUses += 1;
        lastTool = event.toolName;
        // The agent proceeded with the tool → its permission (if any) resolved.
        pending.delete(event.refId);
        break;
      }
      case 'agent.text': {
        assistantMessages += 1;
        break;
      }
      case 'owner.text':
      case 'owner.answer': {
        ownerTurns += 1;
        break;
      }
      default: {
        // tool.ended / usage / notes — no projection impact.
        break;
      }
    }
  }

  return {
    status,
    lastTool,
    pendingPermissions: [...pending.values()],
    error,
    done,
    counts: {
      events: events.length,
      toolUses,
      assistantMessages,
      permissionRequests,
      ownerTurns,
    },
  };
}

// GET …/session/snapshot — first-paint read model for a session: live registry
// flags + the folded state + a cursor the client can `events?since=` from.
export async function getSessionSnapshotHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  res.json({ data: await sessionSnapshotOf(id, ticketId) });
}

export async function sessionSnapshotOf(id: string, ticketId: string) {
  const ticket = await requireTicketOnCr(id, ticketId);

  const bridge = getAgentSessionBridge();
  const events = await getAgentSessionLog().readLatest(ticketId, SNAPSHOT_TAIL_LIMIT);
  const cursor = events.at(-1)?.seq ?? 0;

  return {
    ticketId,
    crId: id,
    correlationId: ticket.correlationId,
    // Live in-memory truth: a session is open in the orchestrator registry and
    // a relay is attached on the bridge. Divergence here is itself a signal.
    hasSession: getAgentSessionService().hasSession(ticketId),
    attached: bridge?.isAttached(ticketId) ?? false,
    // Folded over the TAIL, not the whole transcript: this is a "what is
    // going on right now" read, and a long session's early history cannot
    // change whether a permission is pending.
    state: projectSessionState(events),
    loggedEvents: events.length,
    // The next `events?since=` cursor — pass this to replay only newer events.
    cursor,
  };
}

// GET …/session/events?since=N&limit=M — the transcript from a cursor. `since`
// is a seq, exclusive: pass the highest seq you already have.
export async function getSessionEventsHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  const parsed = sessionEventsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'INVALID_QUERY',
      '`since` must be a non-negative integer cursor and `limit` a positive integer up to 500',
    );
  }
  res.json({ data: await sessionEventsOf(id, ticketId, parsed.data) });
}

export async function sessionEventsOf(
  id: string,
  ticketId: string,
  { since, limit }: { since?: number | undefined; limit?: number | undefined },
) {
  await requireTicketOnCr(id, ticketId);
  const log = getAgentSessionLog();
  const events =
    since === undefined
      ? await log.readLatest(ticketId, limit ?? SNAPSHOT_TAIL_LIMIT)
      : await log.readSince(ticketId, since, limit);

  return {
    ticketId,
    events,
    cursor: events.at(-1)?.seq ?? since ?? 0,
    // True when the page filled: ask again with cursor as `since`.
    hasMore: limit !== undefined && events.length === limit,
  };
}
