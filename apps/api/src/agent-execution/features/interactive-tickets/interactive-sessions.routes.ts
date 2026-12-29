// Phase 3 — the HTTP surface that drives an interactive Agent SDK session for a
// pending interactive ticket. CR-nested (attached to the change-requests router,
// like the resolve handler) so authorization stays symmetric with the CR routes:
//   POST /change-requests/:id/tickets/:ticketId/session         (start)
//   POST /change-requests/:id/tickets/:ticketId/session/submit  (resolve verdict)
//   POST /change-requests/:id/tickets/:ticketId/session/cancel  (close, no verdict)
//
// The handlers depend on the IAgentSessionService port (the orchestrator), never
// on the SDK runner. The orchestrator throws typed errors; we map them to the
// SAME HTTP statuses resolveTicketHandler uses:
//   400  rejected-requires-comments
//   404  unknown ticket (not on the named CR) / no open session
//   409  session already open / ticket not pending / ticket worked in the developer's own editor
//   429  global session concurrency cap reached (Phase 5b)
//   502  workflow signal failed (verdict durable, workflow not signalled)

import type { ResolveTicketBody } from '@rogo/api-schemas';
import type { Request, Response } from 'express';
import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { withRunContext } from '../../../run-context.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { badRequest, HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import type { InteractiveTicketRow } from '../../core/domain/interactive-ticket.js';
import { getAgentSessionService } from '../../core/ports/AgentSessionService.port.js';
import { getInteractiveTicketService } from '../../core/ports/InteractiveTicketService.port.js';
import {
  getAgentSessionBridge,
  roomForTicket,
} from '../../infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  NoSessionForTicketError,
  RejectedRequiresCommentsError,
  SessionAlreadyOpenError,
  SessionCapReachedError,
  TicketNotHostedError,
  TicketNotInteractiveError,
  WorkflowSignalFailedError,
} from '../../infrastructure/agents/sessions/AgentSessionService.js';

// 404 if the ticket isn't on the named CR — mirrors resolveTicketHandler's first
// guard so a wrong-CR id never reaches the orchestrator. Exported so the B4
// session read-model handlers reuse the exact same authorization guard.
export async function requireTicketOnCr(
  crId: string,
  ticketId: string,
): Promise<InteractiveTicketRow> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket?.changeRequestId !== crId) throw notFound('InteractiveTicket', ticketId);
  return ticket;
}

// Translate the orchestrator's typed errors into the HTTP statuses the resolve
// route established. Anything unrecognised re-throws to the error middleware.
function toHttpError(error: unknown): HttpError {
  if (error instanceof RejectedRequiresCommentsError) {
    return new HttpError(400, 'BAD_REQUEST', error.message, undefined, {
      retriable: false,
      remediation: 'resubmit with non-empty comments',
      cause: error,
    });
  }
  if (error instanceof TicketNotInteractiveError) {
    // The ticket is not a pending interactive ticket — not a resumable state.
    return new HttpError(409, 'TICKET_NOT_PENDING', error.message, undefined, {
      retriable: false,
      remediation: 'refresh the ticket list and act on a pending interactive ticket',
      cause: error,
    });
  }
  if (error instanceof TicketNotHostedError) {
    // A `user_session` ticket — the developer's own editor, never hosted here.
    return new HttpError(409, 'TICKET_NOT_HOSTED', error.message, undefined, {
      retriable: false,
      remediation: 'open the step in your own editor ("VS Code") and deliver with /rogo-verdict',
      cause: error,
    });
  }
  if (error instanceof SessionAlreadyOpenError) {
    return new HttpError(409, 'SESSION_ALREADY_OPEN', error.message, undefined, {
      retriable: false,
      remediation: 'join the existing session or cancel it before starting a new one',
      cause: error,
    });
  }
  if (error instanceof SessionCapReachedError) {
    // The global per-process concurrency cap is reached — back off and retry.
    return new HttpError(429, 'SESSION_CAP_REACHED', error.message, undefined, {
      retriable: true,
      remediation: 'concurrency cap reached; retry after a short backoff',
      cause: error,
    });
  }
  if (error instanceof NoSessionForTicketError) {
    return new HttpError(404, 'NO_SESSION', error.message, undefined, {
      retriable: false,
      remediation: 'start a session before sending/submitting',
      cause: error,
    });
  }
  if (error instanceof WorkflowSignalFailedError) {
    return new HttpError(
      502,
      'WORKFLOW_SIGNAL_FAILED',
      'the verdict is committed but the workflow could not be signalled; the ticket stays pending and the next reconcile sweep retries',
      undefined,
      {
        retriable: true,
        remediation: 'the verdict is in git; the reconcile sweep re-signals, or rescan the CR',
        cause: error,
      },
    );
  }
  throw error;
}

// POST .../session — open a session for the pending interactive ticket. Returns
// the session id + the room/connection info the client needs to join the
// realtime stream (Phase 4 lines up on roomForTicket()).
//
// Optional body (operator-managed runs — the cr:test harness):
//   { permissionMode: 'bypassPermissions', extraInstructions: '…' }
// Only 'bypassPermissions' may be requested; anything else is a 400.
export async function startSessionHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  await requireTicketOnCr(id, ticketId);

  const body = (req.body ?? {}) as { permissionMode?: unknown; extraInstructions?: unknown };
  if (body.permissionMode !== undefined && body.permissionMode !== 'bypassPermissions') {
    throw badRequest(
      `permissionMode may only be 'bypassPermissions', got ${JSON.stringify(body.permissionMode)}`,
    );
  }
  if (
    body.extraInstructions !== undefined &&
    (typeof body.extraInstructions !== 'string' || body.extraInstructions.length > 8000)
  ) {
    throw badRequest('extraInstructions must be a string of at most 8000 characters');
  }

  // Idempotent by design. "A session is already open" is the NORMAL case for
  // this route — every reload of the CR page, every second tab, and every
  // pop-out window calls it — so it answers with the existing session instead
  // of a 409. The 409 used to skip the attach() below, which is how a session
  // ended up open but unreachable: nothing routed inbound steering to it and
  // nothing drained its events back out, so typing into it did nothing.
  const options = {
    ...(body.permissionMode === 'bypassPermissions' && {
      permissionMode: 'bypassPermissions' as const,
    }),
    ...(typeof body.extraInstructions === 'string' && {
      extraInstructions: body.extraInstructions,
    }),
  };
  const starter = actorOf(req);
  const started = await startTicketSession(
    id,
    ticketId,
    options,
    starter.kind === 'person' ? starter.sub : undefined,
  );
  res.status(201).json({ data: started });
}

export async function startTicketSession(
  id: string,
  ticketId: string,
  options: { permissionMode?: 'bypassPermissions'; extraInstructions?: string },
  startedBy: string | undefined,
) {
  const ticket = await requireTicketOnCr(id, ticketId);
  let sessionId: string;
  try {
    sessionId = await getAgentSessionService().startForTicket(ticketId, options, startedBy);
    // What it was started with, kept on the ticket: a re-open by a person's message starts it the
    // same way (_plans/mvp-rework/02-base-conversation.md, `cr_step`). Only an open that started
    // the session writes it — a reload that found it open changes nothing.
    await getInteractiveTicketService().setStartOptions(
      ticketId,
      Object.keys(options).length === 0 ? null : options,
    );
  } catch (error) {
    const existing =
      error instanceof SessionAlreadyOpenError
        ? getAgentSessionService().sessionIdFor(ticketId)
        : undefined;
    if (existing === undefined) throw toHttpError(error);
    sessionId = existing;
  }

  // P1.1 canonical id: the ticket's correlationId ties the HTTP call, the socket
  // handshake, and the server-side relay together. Log + attach inside its frame
  // and echo it back so the web client uses the SAME id for its handshake.
  // In the ticket's frame (run-logging 0.3), the HTTP request's ids kept.
  withRunContext({ correlationId: ticket.correlationId, ticketId, changeRequestId: id }, () => {
    getLogger().info({ ticketId, sessionId }, 'session.http.start');
    // Begin relaying the session's events to its room + routing inbound steering
    // back to the orchestrator. No-op when no bridge is wired (route tests).
    getAgentSessionBridge()?.attach(ticketId, ticket.correlationId);
  });

  return {
    sessionId,
    ticketId,
    correlationId: ticket.correlationId,
    room: roomForTicket(ticketId),
  };
}

// POST .../session/submit — resolve the ticket through the existing
// submitHumanVerdict path, then close the session.
export async function submitSessionHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  const body = req.body as ResolveTicketBody;
  res.json({ data: await submitTicketSession(id, ticketId, body, actorId(actorOf(req))) });
}

export async function submitTicketSession(
  id: string,
  ticketId: string,
  body: ResolveTicketBody,
  resolvedByUserId: string,
) {
  const ticket = await requireTicketOnCr(id, ticketId);

  try {
    await getAgentSessionService().submit(ticketId, {
      outcome: body.outcome,
      ...(body.comments !== undefined && { comments: body.comments }),
      resolvedByUserId,
    });
  } catch (error) {
    throw toHttpError(error);
  }

  // In the ticket's frame (run-logging 0.3), the HTTP request's ids kept.
  withRunContext({ correlationId: ticket.correlationId, ticketId, changeRequestId: id }, () => {
    getLogger().info({ ticketId, outcome: body.outcome }, 'session.http.submit');
  });
  return { ticketId, outcome: body.outcome };
}

// POST .../session/cancel — close + unregister the session WITHOUT resolving the
// ticket (it stays pending and can be re-opened). cancel() on a never-started
// ticket is a silent no-op, so this is idempotent.
export async function cancelSessionHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  res.json({ data: await cancelTicketSession(id, ticketId) });
}

// The cancel itself, for the route and the agent interface's `cancel_session`
// (_plans/change-request-agent-interface.md 4.2). Throws the route's HttpErrors: 404 when the
// ticket is not on the CR, and the orchestrator's refusals as `toHttpError` maps them.
export async function cancelTicketSession(
  crId: string,
  ticketId: string,
): Promise<{ ticketId: string; cancelled: true }> {
  const ticket = await requireTicketOnCr(crId, ticketId);

  try {
    await getAgentSessionService().cancel(ticketId);
  } catch (error) {
    throw toHttpError(error);
  }

  // In the ticket's frame (run-logging 0.3), the caller's ids kept.
  withRunContext({ correlationId: ticket.correlationId, ticketId, changeRequestId: crId }, () => {
    getLogger().info({ ticketId }, 'session.http.cancel');
  });
  return { ticketId, cancelled: true };
}
