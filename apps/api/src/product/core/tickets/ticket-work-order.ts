import type { TicketBoardConnections } from '../ports/TicketBoardConnections.port.js';
import type { TicketTriageStore } from '../ports/TicketTriageStore.port.js';
import type { TicketWork } from '../ports/TicketWork.port.js';
import type { TicketWorkLinks } from '../ports/TicketWorkLinks.port.js';
import type { ProposeOperation, TriageOperation } from './triage-record.js';

export interface TicketWorkOrderingDeps {
  readonly links: Pick<TicketWorkLinks, 'byProposal'>;
  readonly store: Pick<TicketTriageStore, 'get'>;
  readonly connections: Pick<TicketBoardConnections, 'get'>;
  readonly work: Pick<TicketWork, 'proposal' | 'order'>;
}

const isPropose = (operation: TriageOperation): operation is ProposeOperation =>
  operation.kind === 'propose';

function pairsWith(
  operations: readonly TriageOperation[],
  proposalId: string,
): [ProposeOperation, ProposeOperation][] {
  const proposals = operations.filter(isPropose);
  const byId = new Map(proposals.map((operation) => [operation.id, operation]));
  return proposals.flatMap((later) =>
    (later.comesAfter ?? []).flatMap((earlierId) => {
      const earlier = byId.get(earlierId);
      if (earlier === undefined) return [];
      const involved = later.proposalId === proposalId || earlier.proposalId === proposalId;
      return involved ? [[later, earlier] as [ProposeOperation, ProposeOperation]] : [];
    }),
  );
}

export class TicketWorkOrdering {
  constructor(private readonly deps: TicketWorkOrderingDeps) {}

  async proposalDecided(proposalId: string): Promise<number> {
    const link = await this.deps.links.byProposal(proposalId);
    if (link?.ticketId === null || link?.ticketId === undefined) return 0;
    const connection = await this.deps.connections.get(link.connectionId);
    if (connection === null) return 0;
    const record = await this.deps.store.get(connection.id, link.ticketId);
    if (record === null) return 0;
    let written = 0;
    for (const [later, earlier] of pairsWith(record.operations, proposalId)) {
      const laterWorkItemId = await this.acceptedWorkItem(later);
      const earlierWorkItemId = await this.acceptedWorkItem(earlier);
      if (laterWorkItemId === null || earlierWorkItemId === null) continue;
      await this.deps.work.order({
        systemId: connection.systemId,
        customerId: connection.customerId,
        laterWorkItemId,
        earlierWorkItemId,
        note: `Monday ticket ${link.ticketId}: "${earlier.title}" comes first.`,
      });
      written += 1;
    }
    return written;
  }

  private async acceptedWorkItem(operation: ProposeOperation): Promise<string | null> {
    if (operation.proposalId === null) return null;
    const proposal = await this.deps.work.proposal(operation.proposalId);
    return proposal?.decision === 'accepted' ? proposal.workItemId : null;
  }
}
