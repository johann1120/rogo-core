import { getChangeRequestGateway } from '../change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  TICKET_WORK_PAGE_SIZE,
  type TicketProposal,
  type TicketProposalDraft,
  type TicketProposer,
  type TicketWork,
  type TicketWorkDetail,
  TicketWorkError,
  type TicketWorkOrder,
  type TicketWorkStatus,
  ticketWorkPage,
} from '../product/core/ports/TicketWork.port.js';
import { Viewer } from '../shared/core/domain/access-scope.js';
import type { SystemActor } from '../shared/core/domain/actor.js';
import { getWorkItemChangeRequests } from '../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { WorkItemProblemsError } from '../work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemOrders } from '../work-tracking/core/ports/WorkItemOrders.port.js';
import {
  getWorkItemProposals,
  type LinkedProposal,
  ProposalRefusedError,
} from '../work-tracking/core/ports/WorkItemProposals.port.js';
import { getWorkItemReader } from '../work-tracking/core/ports/WorkItemReader.port.js';

const ROGO = Viewer.rogo('ticket triage and work policy act on every product');

export interface TicketSystem {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly customerId: string | null;
  readonly proposesForCustomerId: string | null;
}

export interface ComposedTicketWorkDeps {
  readonly systemOf: (systemId: string) => Promise<TicketSystem | null>;
  readonly workItemLink: (displayNumber: string) => string;
}

function answerOf(linked: LinkedProposal): TicketProposal {
  const { proposal } = linked;
  return { id: proposal.id, decision: proposal.status, workItemId: proposal.workItemId };
}

function callerOf(system: TicketSystem): SystemActor {
  return {
    kind: 'system',
    systemId: system.id,
    name: system.name,
    customerId: system.customerId,
    proposesForCustomerId: system.proposesForCustomerId,
  };
}

export class ComposedTicketWork implements TicketWork {
  constructor(private readonly deps: ComposedTicketWorkDeps) {}

  async proposer(systemId: string): Promise<TicketProposer | null> {
    const system = await this.deps.systemOf(systemId);
    return system === null
      ? null
      : {
          id: system.id,
          active: system.active,
          proposalsCustomerId: system.customerId ?? system.proposesForCustomerId,
        };
  }

  async propose(draft: TicketProposalDraft): Promise<TicketProposal> {
    const system = await this.deps.systemOf(draft.systemId);
    if (system?.active !== true)
      throw new TicketWorkError('unknown_system', 'The System is unknown or inactive');
    const caller = callerOf(system);
    try {
      return answerOf(
        await getWorkItemProposals().propose(
          caller,
          {
            kind: draft.kind,
            draft: {
              title: draft.title,
              description: draft.description,
              ...(draft.expected !== null && { expected: draft.expected }),
              ...(draft.steps !== null && { steps: draft.steps }),
            },
            rationale: draft.rationale,
            key: draft.key,
            fileInProjectId: draft.projectId,
          },
          ROGO,
        ),
      );
    } catch (error) {
      if (error instanceof WorkItemProblemsError)
        throw new TicketWorkError('refused', error.message);
      if (!(error instanceof ProposalRefusedError)) throw error;
      const declined =
        error.refusal === 'DECLINED' ? await getWorkItemProposals().byKey(caller, draft.key) : null;
      if (declined !== null) return answerOf(declined);
      throw new TicketWorkError('refused', error.message);
    }
  }

  async order(order: TicketWorkOrder): Promise<void> {
    const system = await this.deps.systemOf(order.systemId);
    if (system?.active !== true)
      throw new TicketWorkError('unknown_system', 'The System is unknown or inactive');
    await getWorkItemOrders().put(
      order.customerId,
      order.laterWorkItemId,
      order.earlierWorkItemId,
      order.note,
      callerOf(system),
      ROGO,
    );
  }

  async proposal(id: string): Promise<TicketProposal | null> {
    const customerId = await getWorkItemProposals().customerOf(id);
    if (customerId === null) return null;
    return answerOf(await getWorkItemProposals().get(customerId, id, ROGO));
  }

  async workItem(customerId: string, id: string): Promise<TicketWorkDetail | null> {
    const item = await getWorkItemReader().detail(customerId, id, ROGO, {
      includeCreationOperation: true,
    });
    if (!item) return null;
    const linked = await getWorkItemProposals().ofWorkItem(customerId, id, ROGO);
    return {
      id: item.id,
      displayNumber: item.displayNumber,
      title: item.title,
      description: item.description,
      projectIds: item.projectIds,
      createdAt: new Date(item.createdAt),
      proposalId: linked?.proposal.id ?? null,
      proposalKey: linked?.proposal.key ?? null,
      opId: item.opId ?? null,
    };
  }
  async workItemsSince(
    customerId: string,
    projectIds: readonly string[],
    since: Date,
    cursor: string | null,
  ) {
    if (projectIds.length === 0) return ticketWorkPage([]);
    const rows = await getWorkItemReader().list(
      customerId,
      {
        projectIds,
        createdSince: since,
        ...(cursor !== null && { cursor }),
        limit: TICKET_WORK_PAGE_SIZE + 1,
      },
      ROGO,
    );
    return ticketWorkPage(rows);
  }

  async workStatus(customerId: string, workItemId: string): Promise<TicketWorkStatus | null> {
    const item = await getWorkItemReader().detail(customerId, workItemId, ROGO);
    if (item === null) return null;
    const links = await getWorkItemChangeRequests().ofWorkItem(workItemId, ROGO);
    const summaries =
      links.length === 0
        ? []
        : await getChangeRequestGateway().summaries(
            links.map((link) => link.changeRequestId),
            ROGO,
          );
    return {
      workItem: {
        id: item.id,
        displayNumber: item.displayNumber,
        status: item.status,
        link: this.deps.workItemLink(item.displayNumber),
      },
      changeRequests: summaries.map((summary) => ({
        status: summary.status,
        stage: summary.stage,
        waitingForYou: summary.waitingForYou,
        prUrl: summary.prUrl,
      })),
    };
  }
}
