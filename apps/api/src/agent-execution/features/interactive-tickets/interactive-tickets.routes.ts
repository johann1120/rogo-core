// Phase 9 — the signal-driven HTTP surface for human-loop tickets.
//   GET  /interactive-tickets/:ticketId                       (CLI fetch)
//   GET  /interactive-tickets/:ticketId/context               (session pop-out)
//   GET  /change-requests/:id/tickets/open                    (panel)
//   POST /change-requests/:id/tickets/:ticketId/resolve       (the heart)
// The resolve handler persists the outcome BEFORE signalling resume, so the
// re-run (Beat 2) is guaranteed to observe a `resolved` ticket (P9-D5).

import { type InteractiveTicketContext, ticketIdParamSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, type Response, Router } from 'express';
import {
  activityTypeDefinition,
  reviewsWorkingTree,
} from '../../../change-requests/core/activities/activity-types.js';
import { workflowIdFor } from '../../../change-requests/core/domain/workflow-id.js';
import {
  InvalidDeliverableError,
  NoDeliverablePayloadError,
} from '../../../change-requests/core/human-loop/deliver-verdict.js';
import {
  AskTicketRefusedError,
  decideTicket,
  RejectionNeedsCommentsError,
  type TicketDecision,
  TicketNotPendingError,
  TicketNotReconciledError,
} from '../../../change-requests/core/human-loop/ticket-decision.js';
import {
  deepLinksForTicket,
  type LinkViewer,
  launcherForTicket,
  resolveUnixAccount,
} from '../../../change-requests/core/human-loop/ticket-deep-link.js';
import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { WorkflowSignalError } from '../../../change-requests/core/reconcile/reconcile-ticket.js';
import { getNotificationService } from '../../../platform/core/ports/NotificationService.port.js';
import { InteractiveTicketNotFoundError } from '../../../shared/core/domain/errors.js';
import type { DevWorktreeRefresh } from '../../../shared/core/domain/types.js';
import { ensureDevWorktree } from '../../core/dev-workspace/ensureDevWorktree.js';
import type { TicketOutcome } from '../../core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../core/ports/InteractiveTicketService.port.js';

// The VS Code deep link is per-VIEWER — its URI carries their unix account —
// so every read path that serialises a ticket has to say who is asking.
function linkViewerOf(req: Request): LinkViewer {
  const actor = actorOf(req);
  return actor.kind === 'person' ? { userId: actor.sub } : null;
}

import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { badRequest, HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { serialiseTicket } from './serialise.js';

// Flat router for the CLI's single-ticket fetch. Mounted at /interactive-tickets.
export const interactiveTicketsRouter: ExpressRouter = Router();

interactiveTicketsRouter.get(
  '/:ticketId',
  validate({ params: ticketIdParamSchema.pick({ ticketId: true }) }),
  async (req, res) => {
    const { ticketId } = req.params as { ticketId: string };
    const ticket = await getInteractiveTicketService().findById(ticketId);
    if (!ticket) throw notFound('InteractiveTicket', ticketId);
    if (ticket.status !== 'pending') {
      throw new HttpError(409, 'TICKET_NOT_PENDING', `ticket ${ticketId} is '${ticket.status}'`);
    }
    res.json({
      data: serialiseTicket(ticket, await deepLinksForTicket(ticket, linkViewerOf(req))),
    });
  },
);

// The minimum the step session's view needs to render itself from one id
// (`interactiveTicketContextSchema`): which CR the ticket belongs to, what to
// call the agent, the record it waits on, and whether it is pending
// (conversation-windows-and-detail-level 3.4). Deliberately NOT gated on
// `status === 'pending'` the way the CLI fetch above is — a finished session's
// transcript is still worth opening, and the view is read-only once the step
// is no longer open.
interactiveTicketsRouter.get(
  '/:ticketId/context',
  validate({ params: ticketIdParamSchema.pick({ ticketId: true }) }),
  async (req, res) => {
    const { ticketId } = req.params as { ticketId: string };
    const ticket = await getInteractiveTicketService().findById(ticketId);
    if (!ticket) throw notFound('InteractiveTicket', ticketId);
    const data: InteractiveTicketContext = {
      id: ticket.id,
      changeRequestId: ticket.changeRequestId,
      crNumber: ticket.crNumber,
      activityType: ticket.activityType,
      activityRecordId: ticket.activityRecordId,
      status: ticket.status,
    };
    res.json({ data });
  },
);

// CR-nested handlers — attached to the change-requests router (mounted at
// /change-requests) so authorization stays symmetric with the CR routes.

export async function listOpenTicketsHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const tickets = await getInteractiveTicketService().listPendingForCr(id);
  const viewer = linkViewerOf(req);
  const data = await Promise.all(
    tickets.map(async (t) => serialiseTicket(t, await deepLinksForTicket(t, viewer))),
  );
  res.json({ data });
}

// POST /:id/tickets/:ticketId/vscode-workspace
//
// The "Open in VS Code" button's first call. The deep link on a ticket is a
// pure derivation — it names a directory that may not exist yet — so opening it
// blind would drop the developer into a VS Code window on a missing folder.
// This creates (idempotently) their own worktree for the CR and provisions the
// dev-branch `/rogo-verdict`, then hands back the link to navigate to.
//
// A POST, not a GET: it provisions. Snapshot reads stay free of side effects.
export async function openVscodeWorkspaceHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  res.json({ data: await openTicketWorkspace(id, ticketId, linkViewerOf(req)) });
}

export async function openTicketWorkspace(id: string, ticketId: string, viewer: LinkViewer) {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket?.changeRequestId !== id) throw notFound('InteractiveTicket', ticketId);

  // Same null rules as the read path — if there is no link to give, there is
  // nothing to provision either, and a worktree nobody can open is litter.
  const links = await deepLinksForTicket(ticket, viewer);
  const unixAccount = await resolveUnixAccount(viewer);
  if (links.vscodeRemote === null || unixAccount === null) {
    throw new HttpError(
      409,
      'NO_VSCODE_WORKSPACE',
      'no VS Code workspace for this ticket — no unix account for the viewer (set ROGO_SSH_USER, or map them with `pnpm dev:account map`), or ROGO_SSH_HOST is unset',
    );
  }

  // Resolved through the SAME helper the link builder used, so the worktree
  // provisioned here is the one the returned link opens — and the tooling
  // written into it is the harness's the activity actually resolved to
  // (harness-session-modes Phase 4).
  const found = await launcherForTicket(ticket);
  // The step the worktree is being opened FOR, so the harness can write an
  // orientation skill naming it. Everything comes off the ticket, and the
  // ticket is re-read on every open — so a redo, or the next cycle of a gate,
  // rewrites the skill to the step that is live now rather than leaving the
  // developer pointed at the folder they worked last time.
  const cr = await getChangeRequestService().findById(ticket.changeRequestId);
  const step =
    ticket.stepKey === null || cr === null
      ? null
      : {
          ticketId: ticket.id,
          crId: ticket.changeRequestId,
          crNumber: ticket.crNumber,
          crSlug: ticket.crSlug,
          crTitle: cr.title,
          activityType: ticket.activityType,
          activityLabel:
            activityTypeDefinition(ticket.activityType)?.displayName ?? ticket.activityType,
          stepKey: ticket.stepKey,
          crBranch: ticket.branch,
        };
  const info = await ensureDevWorktree(
    ticket.repositoryId,
    ticket.changeRequestId,
    ticket.branch,
    unixAccount,
    found?.launcher ?? null,
    step,
    // A code review opens the CR worktree itself — its subject is the
    // developer's uncommitted edits, and a private checkout of the CR branch
    // tip contains none of them. Same answer the deep link used, from the same
    // declaration, so the folder provisioned here is the folder the link opens.
    reviewsWorkingTree(ticket.activityType),
  );
  // First open owns the step. An agent assignment is per activity at a scope,
  // never per person, so nobody was picked in advance — the claim records who
  // actually took it, and tells a second developer the step is already
  // someone's before they design the same thing twice into the same folder.
  const owner =
    viewer === null ? null : await getInteractiveTicketService().claim(ticketId, viewer.userId);
  const claimedByOther =
    viewer !== null && owner !== null && owner.assigneeUserId !== viewer.userId;
  return {
    deepLink: links.vscodeRemote,
    worktreePath: info.path,
    branch: info.branch,
    assigneeUserId: owner?.assigneeUserId ?? null,
    ...(claimedByOther && { claimedBy: owner.assigneeUserId }),
    // A reused worktree is brought up to the CR branch tip so this cycle's
    // brief and the reviewer's findings are actually in the tree that
    // opens. When it could NOT be — the dev has uncommitted work, or their
    // own commits — the caller has to say so: designing against last
    // cycle's brief is silent otherwise. See `DevWorktreeRefresh`.
    refresh: info.refresh.state,
    ...(staleWarning(info.refresh, info.baseBranch) !== null && {
      warning: staleWarning(info.refresh, info.baseBranch),
    }),
  };
}

// Plain English for the two states that leave the developer behind. Both are
// their own work, so the fix is theirs too — Rogo never rebases for them.
function staleWarning(refresh: DevWorktreeRefresh, crBranchName: string): string | null {
  switch (refresh.state) {
    case 'dirty': {
      return `Your worktree has uncommitted changes, so it was NOT updated — it may be missing this step's brief and the reviewer's findings. Commit or stash, then \`git pull --rebase origin ${crBranchName}\`.`;
    }
    case 'diverged': {
      return `Your branch has ${String(refresh.ahead)} commit(s) of its own and is ${String(refresh.behind)} behind ${crBranchName}, so it was NOT fast-forwarded — it may be missing this step's brief and the reviewer's findings. Run \`git pull --rebase origin ${crBranchName}\`.`;
    }
    // The CR worktree is at the CR branch by definition and is dirty on
    // purpose — "commit or stash" is the opposite of what a code reviewer
    // should do with the code they are reviewing.
    case 'cr-worktree':
    case 'up-to-date':
    case 'fast-forwarded':
    case 'absent':
    case 'no-base': {
      return null;
    }
  }
}

export async function resolveTicketHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  const body = req.body as { outcome: string; comments?: string };
  const by = actorOf(req);
  // The verdict, the reconcile and the signal: the ticket-decision service the agent
  // interface's tools call too (_plans/change-request-agent-interface.md 4.1).
  let decided: TicketDecision;
  try {
    decided = await decideTicket({
      changeRequestId: id,
      ticketId,
      outcome: body.outcome as TicketOutcome,
      ...(body.comments !== undefined && { comments: body.comments }),
      by,
    });
  } catch (error) {
    throw resolveHttpError(error, ticketId, id);
  }

  // Best-effort: clear the originating notification for this CR.
  try {
    const recipientId = actorId(by);
    const open = await getNotificationService().listForUser(recipientId, { unreadOnly: true });
    const match = open.find((n) => n.changeRequestId === id);
    if (match) await getNotificationService().markRead(match.id);
  } catch (error) {
    // Not load-bearing: the verdict stands; the failure is on the log (run-logging 9.2). The
    // request's frame carries the CR and the ticket.
    getLogger().warn({ err: error }, 'ticket_decision.notification_clear_failed');
  }

  res.json({ data: serialiseTicket(decided.ticket) });
}

// The ticket-decision service's refusals as the resolve route has always answered them:
// not on this CR → 404; not pending → 409 TICKET_ALREADY_RESOLVED; a rejection without
// comments or a verdict the scribe refused → 400; signal failure → 502 (the ticket stays
// PENDING, the verdict is durable in git, the next reconcile sweep retries the signal); no
// resolution → 500.
function resolveHttpError(error: unknown, ticketId: string, crId: string): unknown {
  if (error instanceof InteractiveTicketNotFoundError) {
    return notFound('InteractiveTicket', ticketId, error);
  }
  if (error instanceof TicketNotPendingError) {
    return new HttpError(409, 'TICKET_ALREADY_RESOLVED', error.message, undefined, {
      cause: error,
    });
  }
  if (error instanceof AskTicketRefusedError) {
    return new HttpError(409, 'ASK_TICKET', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof RejectionNeedsCommentsError)
    return badRequest(error.message, undefined, error);
  if (error instanceof InvalidDeliverableError) return badRequest(error.message, undefined, error);
  if (error instanceof NoDeliverablePayloadError)
    return badRequest(error.message, undefined, error);
  if (error instanceof WorkflowSignalError) {
    getLogger().warn(
      { ticketId, workflowId: workflowIdFor(crId), error },
      'interactive_ticket.resolve.signal_failed',
    );
    return new HttpError(
      502,
      'WORKFLOW_SIGNAL_FAILED',
      'the verdict is committed but the workflow could not be signalled; the ticket stays pending and the next reconcile sweep retries',
      undefined,
      { cause: error },
    );
  }
  if (error instanceof TicketNotReconciledError) {
    return new HttpError(500, 'DELIVERABLE_NOT_RECONCILED', error.message, undefined, {
      cause: error,
    });
  }
  return error;
}
