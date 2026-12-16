// The reconciler's sweep (_plans/git-derived-doneness.md §4): every pending
// ticket, evaluated at its CR branch head. Inlets only wake it early — the
// timer pass is the guarantee of convergence:
//   - timer (`startReconcileTimer`)           every WEBHOOK_RECONCILE_INTERVAL_MS
//   - GitHub push webhook                     the CR whose branch was pushed
//   - manual rescan endpoint                  one CR, on demand
//   - UI resolve / session submit             one ticket, right after its commit
// All of them end in `reconcileTicket`; none resolves or signals on its own.

import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { agentField } from '../../../platform/core/audit/action.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { noteSweepFailure, startSweep, withRunContext } from '../../../run-context.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { reconcileCrInputs } from '../state/control-inputs.js';

import {
  type CommittedDeliverable,
  committedDeliverableOf,
  type ReconcileOutcome,
  reconcileTicket,
} from './reconcile-ticket.js';

export interface SweepResult {
  scanned: number;
  done: number;
  outcomes: { ticketId: string; outcome: ReconcileOutcome }[];
}

async function reconcileEach(
  tickets: readonly { id: string; changeRequestId: string }[],
  sync: boolean,
): Promise<SweepResult> {
  const outcomes: SweepResult['outcomes'] = [];
  let done = 0;
  for (const ticket of tickets) {
    try {
      // Each ticket in its change request's frame (run-logging 0.3).
      const outcome = await withRunContext(
        { changeRequestId: ticket.changeRequestId, ticketId: ticket.id },
        () => reconcileTicket(ticket.id, { sync }),
      );
      outcomes.push({ ticketId: ticket.id, outcome });
      if (outcome.done) done += 1;
    } catch (error) {
      getLogger().warn(
        { ticketId: ticket.id, changeRequestId: ticket.changeRequestId, err: error },
        'reconcile.ticket_failed',
      );
    }
  }
  return { scanned: tickets.length, done, outcomes };
}

// Every pending ticket, any CR. Syncs from origin so pushes made elsewhere
// (a local Claude Code session) are seen even when no webhook ever arrived.
export async function reconcilePendingTickets(): Promise<SweepResult> {
  await reconcileCrInputs();
  const pending = await getInteractiveTicketService().listPending();
  return reconcileEach(pending, true);
}

// One CR's pending tickets — the push webhook and the rescan endpoint, and the agent interface's
// `reconcile_cr`. Given an act's `context` (_plans/change-request-agent-interface.md 2.7), the
// reconcile is on the record: one `cr.reconcile_requested` for the change request, with how many
// tickets were evaluated and resolved. The webhook and the endpoint pass none and write none.
export async function reconcileChangeRequest(
  changeRequestId: string,
  options: { sync: boolean; context?: ActionAuditContext },
): Promise<SweepResult> {
  const pending = await getInteractiveTicketService().listPendingForCr(changeRequestId);
  const result = await reconcileEach(pending, options.sync);
  if (options.context !== undefined) {
    emitAudit({
      type: 'cr.reconcile_requested',
      subject: { changeRequestId },
      payload: {
        by: options.context.requestedBy,
        sync: options.sync,
        scanned: result.scanned,
        done: result.done,
        ...agentField(options.context, 'done'),
      },
    });
  }
  return result;
}

// A push to a repository Rogo knows, on a branch some CR there RECORDED as
// its own → that CR's id. Anything else (an unknown repo, a branch no CR
// owns, a tag) is not ours. Looked up, never parsed: the branch name is
// data on the CR row, and a CR keeps whatever name it was created under.
export async function changeRequestForPush(
  repoFullName: string | undefined,
  ref: string,
): Promise<string | null> {
  if (repoFullName === undefined || !ref.startsWith('refs/heads/')) return null;
  const branch = ref.slice('refs/heads/'.length);
  const repo = await getRepositoryService().findByGithubFullName(repoFullName);
  if (!repo) return null;
  const cr = await getChangeRequestService().findByFeatureBranch(repo.id, branch);
  return cr?.id ?? null;
}

// The periodic pass. `intervalMs` must be positive — there is no "off": a
// pipeline with no timer would only converge by luck.
export function startReconcileTimer(intervalMs: number): () => void {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error(
      `WEBHOOK_RECONCILE_INTERVAL_MS must be a positive integer (got ${String(intervalMs)}) — the reconcile timer is the convergence guarantee and cannot be off`,
    );
  }
  const sweep = startSweep({
    name: 'reconcile',
    intervalMs,
    initial: false,
    overlap: 'allow',
    shutdown: 'drain',
    work: async () => {
      try {
        const r = await reconcilePendingTickets();
        if (r.done > 0) getLogger().info({ scanned: r.scanned, done: r.done }, 'reconcile.swept');
      } catch (error) {
        noteSweepFailure();
        getLogger().warn({ error }, 'reconcile.sweep_failed');
      }
    },
  });
  getLogger().info({ intervalMs }, 'reconcile.timer_started');
  return () => {
    sweep.stop();
  };
}

// Read only (_plans/change-request-agent-interface.md 3.1): each pending ticket of one change
// request, and whether a reconcile pass would deliver its committed deliverable now — what
// `reconcile_cr` acts alone on. Nothing is synced from origin: a deliverable pushed elsewhere and
// not yet fetched is not seen here (the act itself syncs).
export async function committedDeliverables(
  changeRequestId: string,
): Promise<CommittedDeliverable[]> {
  const pending = await getInteractiveTicketService().listPendingForCr(changeRequestId);
  const out: CommittedDeliverable[] = [];
  for (const ticket of pending) out.push(await committedDeliverableOf(ticket));
  return out;
}
