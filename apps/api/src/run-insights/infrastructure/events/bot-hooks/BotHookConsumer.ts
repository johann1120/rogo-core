// The `rogo-bot-hooks` consumer (_plans/cr-retro/improvement-bot.md, 2.3): an event of a hooked
// type becomes one delivery per active subscription of its customer. The group is created at `$`:
// a hook made today is not sent the stream's backlog (a person's redelivery is). Every failure is
// logged and the message acked.

import type { WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../../logger.js';
import type { IEventConsumer } from '../../../../shared/infrastructure/events/IEventConsumer.js';
import type { BotHooks } from '../../../core/bot-hooks/BotHooks.js';
import { isHooked } from '../../../core/bot-hooks/domain.js';

export class BotHookConsumer implements IEventConsumer {
  constructor(private readonly hooks: Pick<BotHooks, 'fold'>) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (!isHooked(event.type)) return;
    try {
      await this.hooks.fold(event);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId },
        'bot_hooks.consumer.failed',
      );
    }
  }
}
