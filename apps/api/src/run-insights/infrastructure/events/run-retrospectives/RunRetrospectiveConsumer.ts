// The `rogo-run-retrospectives` consumer (_plans/cr-retro/run-retrospective-service.md, 4.5): on
// `cr.run_record.sealed`, a completed CR's automatic retrospectives are queued for the reconciler.
// The group is created at `$`, so the first boot does not run retrospectives on every CR sealed
// since the recording cutoff; the reconciler's backstop covers a lost event. Every failure is
// logged and the message acked.

import type {
  CrRunRecordSealedData,
  WorkflowEvent,
} from '../../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../../logger.js';
import type { IEventConsumer } from '../../../../shared/infrastructure/events/IEventConsumer.js';
import type { RunRetrospectiveService } from '../../../core/run-retrospectives/RunRetrospectiveService.js';

export class RunRetrospectiveConsumer implements IEventConsumer {
  constructor(private readonly service: Pick<RunRetrospectiveService, 'queueAutomatic'>) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (event.type !== 'cr.run_record.sealed') return;
    const { recordId } = event.data as unknown as CrRunRecordSealedData;
    try {
      await this.service.queueAutomatic(recordId);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, recordId, eventId: event.eventId },
        'run_retrospective.consumer.failed',
      );
    }
  }
}
