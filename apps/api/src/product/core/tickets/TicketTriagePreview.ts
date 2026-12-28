import { randomUUID } from 'node:crypto';
import type { TicketBoardRunInput } from '@rogo/api-schemas';
import type { ISweepLeases } from '../../../shared/core/ports/SweepLeases.port.js';
import { TicketBoardRefusedError } from '../ports/TicketBoardAdmin.port.js';
import type { TicketBoardControls } from '../ports/TicketBoardControls.port.js';
import { TicketBoardError } from '../ports/TicketBoards.port.js';
import { TICKET_PREVIEW_TTL_MS, type TicketPreviews } from '../ports/TicketPreviews.port.js';
import { connectionScopeProblems } from './connection-scope.js';
import { describePlan } from './describe-plan.js';
import type { TicketStatusMirror } from './TicketStatusMirror.js';
import { type TicketTriageDeps, TriageFailure, TriagePass } from './TicketTriageService.js';
import { TICKET_TRIAGE_LEASE_TTL_MS, ticketTriageLeaseKey } from './triage-lease.js';

async function checked<T>(action: Promise<T>) {
  try {
    return await action;
  } catch (error) {
    if (error instanceof TicketBoardError) {
      if (error.category === 'TICKET_NOT_ON_BOARD')
        throw new TicketBoardRefusedError(
          'TICKET_NOT_ON_BOARD',
          'Choose an item on the Tickets board.',
        );
      throw new TicketBoardRefusedError('BOARD_UNAVAILABLE', error.category);
    }
    if (error instanceof TicketBoardRefusedError) throw error;
    throw new TicketBoardRefusedError(
      'TRIAGE_FAILED',
      error instanceof TriageFailure
        ? error.category
        : 'Could not complete the requested operation.',
    );
  }
}

export class TicketTriagePreview implements TicketBoardControls {
  constructor(
    private readonly deps: TicketTriageDeps,
    private readonly mirror: Pick<TicketStatusMirror, 'runOne'>,
    private readonly previews: TicketPreviews,
    private readonly leases: ISweepLeases,
  ) {}
  private async pass(connectionId: string) {
    const connection = await this.deps.connections.get(connectionId);
    if (!connection) throw new TicketBoardRefusedError('NOT_FOUND', 'Unknown board connection.');
    if (!connection.enabled || !connection.catchAllItemId)
      throw new TicketBoardRefusedError(
        'CONNECTION_DISABLED',
        'Enable and map this connection first.',
      );
    const problems = await connectionScopeProblems(connection, this.deps.scope);
    if (problems.length > 0)
      throw new TicketBoardRefusedError('OUTSIDE_CUSTOMER', 'Check the connection scope.');
    return new TriagePass(
      this.deps,
      connection,
      AbortSignal.timeout(TICKET_TRIAGE_LEASE_TTL_MS - 60_000),
    );
  }
  async of(connectionId: string, ticketId: string) {
    const pass = await this.pass(connectionId);
    return pass.manual(ticketId, 'preview', async () => {
      const prepared = await checked(pass.preview(ticketId));
      if (!prepared)
        throw new TicketBoardRefusedError('NOTHING_TO_DO', 'No pending work for this ticket.');
      const previewId = randomUUID();
      await this.previews.save({
        ...prepared,
        id: previewId,
        connectionId,
        ticketId,
        createdAt: pass.now(),
      });
      return {
        previewId,
        verdict: prepared.verdict,
        outcome: prepared.document.outcome,
        lines: describePlan(prepared.document),
      };
    });
  }
  async run({ connectionId, previewId, workItemId }: TicketBoardRunInput) {
    const key = ticketTriageLeaseKey(connectionId);
    const holder = randomUUID();
    if (!(await this.leases.acquire(key, holder, TICKET_TRIAGE_LEASE_TTL_MS)))
      throw new TicketBoardRefusedError('PASS_BUSY', 'This connection is in use.');
    try {
      const pass = await this.pass(connectionId);
      if (workItemId)
        return { written: await checked(this.mirror.runOne(connectionId, workItemId)) };
      const preview = previewId ? await this.previews.get(connectionId, previewId) : null;
      if (!preview || pass.now().getTime() - preview.createdAt.getTime() >= TICKET_PREVIEW_TTL_MS)
        throw new TicketBoardRefusedError('PREVIEW_STALE', 'Preview this ticket again.');
      return {
        outcome: await pass.manual(preview.ticketId, 'apply', () =>
          checked(pass.applyPreview(preview)),
        ),
      };
    } finally {
      await this.leases.release(key, holder);
    }
  }
}
