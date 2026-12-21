import type { WorkSignalMessage } from '../../../dispatch/infrastructure/events/RedisWorkSignal.js';

export interface IntakeWorkItemDeps {
  workItemChanged: (customerId: string, workItemId: string) => Promise<void>;
  logger: { warn: (fields: object, message: string) => void };
}

export class IntakeWorkItemConsumer {
  constructor(private readonly deps: IntakeWorkItemDeps) {}

  async signal(message: Pick<WorkSignalMessage, 'customerId' | 'subject'>): Promise<void> {
    const { customerId, subject } = message;
    if (subject.type !== 'work_item') return;
    try {
      await this.deps.workItemChanged(customerId, subject.id);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, customerId, workItemId: subject.id },
        'cr_intake.work_item_changed.failed',
      );
    }
  }
}
