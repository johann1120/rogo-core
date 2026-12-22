import type { Logger } from 'pino';

import type { WorkflowEvent } from '../change-requests/core/domain/workflow.js';
import type { WorkSignalMessage } from '../dispatch/infrastructure/events/RedisWorkSignal.js';
import { Viewer } from '../shared/core/domain/access-scope.js';

const ROGO = Viewer.rogo('ticket triage and work policy act on every product');

type ProposalAnnouncement = 'work_proposal.created' | 'work_proposal.changed';

export interface WorkByPolicyActs {
  intakeChanged(customerId: string, intakeId: string): Promise<unknown>;
  ticketOpened(changeRequestId: string): Promise<unknown>;
  proposalCreated(customerId: string, proposalId: string): Promise<unknown>;
}

export interface ProposalAnnouncer {
  announce(
    customerId: string,
    proposalId: string,
    type: ProposalAnnouncement,
    viewer: Viewer,
  ): Promise<unknown>;
}

export interface WorkPolicyConsumerDeps {
  readonly policy: WorkByPolicyActs;
  readonly proposals: ProposalAnnouncer;
  readonly logger: Pick<Logger, 'warn'>;
}

const PROPOSAL_EVENTS = new Map([
  ['work.signal.proposal_created', 'work_proposal.created'],
  ['work.signal.proposal_decided', 'work_proposal.changed'],
] as const);

function proposalOf(event: WorkflowEvent): { customerId: string; proposalId: string } | null {
  const { customerId, proposalId } = event.data;
  if (typeof customerId !== 'string' || typeof proposalId !== 'string') return null;
  return { customerId, proposalId };
}

export class WorkPolicyConsumer {
  constructor(private readonly deps: WorkPolicyConsumerDeps) {}

  async consume(event: WorkflowEvent): Promise<void> {
    const announced = new Map<string, 'work_proposal.created' | 'work_proposal.changed'>(
      PROPOSAL_EVENTS,
    ).get(event.type);
    if (announced !== undefined) {
      await this.proposal(event, announced);
      return;
    }
    if (event.type !== 'cr.changed' || event.data['reason'] !== 'ticket.opened') return;
    if (event.changeRequestId === '') return;
    try {
      await this.deps.policy.ticketOpened(event.changeRequestId);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, changeRequestId: event.changeRequestId, eventId: event.eventId },
        'product.policy.release_failed',
      );
    }
  }

  private async proposal(
    event: WorkflowEvent,
    announced: 'work_proposal.created' | 'work_proposal.changed',
  ): Promise<void> {
    const found = proposalOf(event);
    if (found === null) return;
    try {
      await this.deps.proposals.announce(found.customerId, found.proposalId, announced, ROGO);
      if (announced === 'work_proposal.created')
        await this.deps.policy.proposalCreated(found.customerId, found.proposalId);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, ...found, eventId: event.eventId },
        'product.policy.accept_failed',
      );
    }
  }

  async signal(message: WorkSignalMessage): Promise<void> {
    if (message.subject.type !== 'intake') return;
    try {
      await this.deps.policy.intakeChanged(message.customerId, message.subject.id);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, customerId: message.customerId, subject: message.subject },
        'product.policy.start_failed',
      );
    }
  }
}
