import type { TicketBoardConnections } from '../ports/TicketBoardConnections.port.js';
import type { TicketTriageStore } from '../ports/TicketTriageStore.port.js';
import type { TicketWorkLinks } from '../ports/TicketWorkLinks.port.js';
import { mondayItemUrl } from './triage-comments.js';
import type { ProposeOperation } from './triage-record.js';

export interface ProposalTicket {
  readonly id: string;
  readonly name: string | null;
  readonly url: string | null;
  readonly module: string | null;
}

export interface ProposalTicketFacts {
  readonly ticket: ProposalTicket;
  readonly summary: string | null;
}

export interface TicketProposalFactsDeps {
  readonly links: () => Pick<TicketWorkLinks, 'byProposal'>;
  readonly triage: () => Pick<TicketTriageStore, 'get'>;
  readonly connections: () => Pick<TicketBoardConnections, 'get'>;
}

export class TicketProposalFacts {
  constructor(private readonly deps: TicketProposalFactsDeps) {}

  async of(proposalId: string): Promise<ProposalTicketFacts | null> {
    const link = await this.deps.links().byProposal(proposalId);
    if (link?.ticketId == null) return null;
    const { ticketId } = link;
    const [connection, record] = await Promise.all([
      this.deps.connections().get(link.connectionId),
      this.deps.triage().get(link.connectionId, ticketId),
    ]);
    const operation = record?.operations.find(
      (candidate): candidate is ProposeOperation =>
        candidate.kind === 'propose' &&
        (candidate.proposalId === proposalId ||
          ('createdBy' in candidate.devItem && candidate.devItem.createdBy === link.key)),
    );
    const label = record?.devItems.find((item) => item.id === link.devItemId)?.projectLabel ?? null;
    return {
      ticket: {
        id: ticketId,
        name: operation?.ticketName ?? null,
        url: connection === null ? null : mondayItemUrl(connection.ticketsBoardId, ticketId),
        module: operation?.moduleName ?? label,
      },
      summary: operation?.summary ?? null,
    };
  }
}

let implementation: TicketProposalFacts | undefined;

export function registerTicketProposalFacts(service: TicketProposalFacts): void {
  implementation = service;
}

export function getTicketProposalFacts(): TicketProposalFacts {
  if (!implementation) throw new Error('TicketProposalFacts not wired');
  return implementation;
}

export function resetTicketProposalFacts(): void {
  implementation = undefined;
}
