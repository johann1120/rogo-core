// The `rogo-run-audit` consumer (_plans/cr-retro/run-audit-service.md, 3.4): on
// `cr.run_record.sealed`, the record is audited under the current set. The group is created at
// `$`; the sweeper audits what it missed, the records sealed before it existed included. Every
// failure is logged and the message acked.

import type {
  CrRunRecordSealedData,
  WorkflowEvent,
} from '../../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../../logger.js';
import type { IEventConsumer } from '../../../../shared/infrastructure/events/IEventConsumer.js';
import type { RunAuditService } from '../../../core/run-audit/RunAuditService.js';

export class RunAuditConsumer implements IEventConsumer {
  constructor(private readonly service: Pick<RunAuditService, 'auditRecord'>) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (event.type !== 'cr.run_record.sealed') return;
    const { recordId } = event.data as unknown as CrRunRecordSealedData;
    try {
      await this.service.auditRecord(recordId);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, recordId, eventId: event.eventId },
        'run_audit.consumer.failed',
      );
    }
  }
}
