import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { WorkflowEvent } from '../change-requests/core/domain/workflow.js';
import type { WorkSignalMessage } from '../dispatch/infrastructure/events/RedisWorkSignal.js';
import { Viewer } from '../shared/core/domain/access-scope.js';
import { withHistory } from '../shared/core/domain/question-history.js';

const ROGO = Viewer.rogo('ticket triage and work policy act on every product');

const PROPOSAL_DECIDED = 'work.signal.proposal_decided';
const CR_MOVES: ReadonlySet<string> = new Set([
  'cr.state.changed',
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
]);

export interface TicketStatusMirroring {
  proposalDecided(proposalId: string): Promise<unknown>;
  workItemChanged(workItemId: string, customerId?: string): Promise<unknown>;
}

export interface TicketWorkOrderingOnDecision {
  proposalDecided(proposalId: string): Promise<unknown>;
}

export interface TicketStatusConsumerDeps {
  readonly mirror: TicketStatusMirroring;
  readonly ordering: TicketWorkOrderingOnDecision;
  readonly enabled: () => Promise<boolean>;
  readonly workItemOfChangeRequest: (
    changeRequestId: string,
    viewer: Viewer,
  ) => Promise<string | null>;
  readonly logger: Pick<Logger, 'warn'>;
}

export class TicketStatusConsumer {
  constructor(private readonly deps: TicketStatusConsumerDeps) {}

  consume(event: WorkflowEvent): Promise<void> {
    return withHistory(
      {
        trigger: 'event',
        eventId: event.eventId ?? event.correlationId,
        changeRequestId: event.changeRequestId,
      },
      () => this.consumeEvent(event),
    );
  }

  private async consumeEvent(event: WorkflowEvent): Promise<void> {
    try {
      if (!(await this.deps.enabled())) return;
      if (event.type === PROPOSAL_DECIDED) {
        const proposalId = event.data['proposalId'];
        if (typeof proposalId !== 'string') return;
        await this.orderAfterDecision(event, proposalId);
        await this.deps.mirror.proposalDecided(proposalId);
        return;
      }
      if (CR_MOVES.has(event.type) && event.changeRequestId !== '')
        await this.changeRequestMoved(event.changeRequestId);
    } catch (error) {
      this.deps.logger.warn(
        {
          err: error,
          type: event.type,
          changeRequestId: event.changeRequestId,
          correlationId: event.correlationId,
          eventId: event.eventId,
        },
        'product.tickets.mirror_failed',
      );
    }
  }

  private async orderAfterDecision(event: WorkflowEvent, proposalId: string): Promise<void> {
    try {
      await this.deps.ordering.proposalDecided(proposalId);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, proposalId, eventId: event.eventId, correlationId: event.correlationId },
        'product.tickets.order_failed',
      );
    }
  }

  signal(message: WorkSignalMessage): Promise<void> {
    return withHistory(
      { trigger: 'signal', eventId: randomUUID(), customerId: message.customerId },
      () => this.consumeSignal(message),
    );
  }

  private async consumeSignal(message: WorkSignalMessage): Promise<void> {
    try {
      const { subject } = message;
      if (subject.type !== 'work_item' && subject.type !== 'change_request') return;
      if (!(await this.deps.enabled())) return;
      await (subject.type === 'work_item'
        ? this.deps.mirror.workItemChanged(subject.id, message.customerId)
        : this.changeRequestMoved(subject.id, message.customerId));
    } catch (error) {
      this.deps.logger.warn(
        { err: error, customerId: message.customerId, subject: message.subject },
        'product.tickets.mirror_failed',
      );
    }
  }

  private async changeRequestMoved(changeRequestId: string, customerId?: string): Promise<void> {
    const workItemId = await this.deps.workItemOfChangeRequest(changeRequestId, ROGO);
    if (workItemId === null) return;
    await (customerId
      ? this.deps.mirror.workItemChanged(workItemId, customerId)
      : this.deps.mirror.workItemChanged(workItemId));
  }
}
