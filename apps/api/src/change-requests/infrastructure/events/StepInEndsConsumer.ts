// The step-in's ends on the change request's moves (_plans/mvp-rework/04-join-any-session.md,
// "API"): `cr.state.changed` wakes a live checkpoint ownership check. A delayed event or the
// checkpoint before a step-in park must not end the currently owned session. Obsolete stopped
// and unclaimed carried-on sessions retire only while their checked revision remains current.
//
// Its own group on the events stream, created at `$`. Every failure is logged and the message
// acked: a missed end leaves a row the person's next look, or redo, ends.

import { crStatusSchema } from '@rogo/api-schemas';

import { crLogger } from '../../../logger.js';
import type { IEventConsumer } from '../../../shared/infrastructure/events/IEventConsumer.js';
import type { WorkflowEvent } from '../../core/domain/workflow.js';
import type { StepInService } from '../../core/step-in/StepInService.js';

export class StepInEndsConsumer implements IEventConsumer {
  constructor(private readonly service: () => Pick<StepInService, 'moved'>) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (event.type !== 'cr.state.changed' || event.changeRequestId === '') return;
    const to = crStatusSchema.safeParse(event.data['toStatus']);
    if (!to.success) return;
    const from = crStatusSchema.safeParse(event.data['fromStatus']);
    try {
      await this.service().moved(event.changeRequestId, from.success ? from.data : null, to.data);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId, toStatus: to.data },
        'step_in.ends.failed',
      );
    }
  }
}
