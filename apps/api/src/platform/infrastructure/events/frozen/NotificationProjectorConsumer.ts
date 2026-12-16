// Phase 10 — materializes operator-facing notifications from the CR event
// stream (P10-D12). A third consumer group on EVENTS_STREAM, alongside the
// archiver + Socket.io fan-out. The workflow stays free of notification
// concerns (event-sourced, OCP); recipient = the CR's `createdBy`.
//
// It acts on completion / failure / genuine blockers only. A `cr.blocked`
// with `blockKind: 'human'` is Phase 9's job (the agent already notified the
// reviewer) — projecting it too would double-notify, so it's ignored.

import type {
  CrBlockedData,
  WorkflowEvent,
} from '../../../../change-requests/core/domain/workflow.js';
import { getChangeRequestService } from '../../../../change-requests/core/ports/ChangeRequestService.port.js';
import type { IEventConsumer } from '../../../../shared/infrastructure/events/IEventConsumer.js';
import type {
  CreateNotificationInput,
  NotificationSeverity,
  NotificationType,
} from '../../../core/domain/notification.js';
import { getNotificationService } from '../../../core/ports/NotificationService.port.js';

// AUTH_BYPASS stub user — the recipient when a CR has no `createdBy` (dev).
const FALLBACK_RECIPIENT = 'dev-bypass-user';

interface Projected {
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  message: string | null;
}

export class NotificationProjectorConsumer implements IEventConsumer {
  async consume(event: WorkflowEvent): Promise<void> {
    const projected = this.project(event);
    if (!projected) return;

    const cr = await getChangeRequestService().findById(event.changeRequestId);
    const crLabel = cr ? `CR-${String(cr.crNumber)}` : 'CR';
    const recipient = cr?.createdBy ?? FALLBACK_RECIPIENT;

    const input: CreateNotificationInput = {
      changeRequestId: event.changeRequestId,
      recipientUserId: recipient,
      type: projected.type,
      severity: projected.severity,
      title: projected.title.replace('{cr}', crLabel),
      message: projected.message,
    };
    await getNotificationService().create(input);
  }

  private project(event: WorkflowEvent): Projected | null {
    switch (event.type) {
      case 'cr.workflow.completed': {
        return {
          type: 'workflow_complete',
          severity: 'info',
          title: '{cr} completed',
          message: null,
        };
      }
      case 'cr.workflow.failed': {
        const reason = typeof event.data['error'] === 'string' ? event.data['error'] : null;
        return {
          type: 'info',
          severity: 'error',
          title: '{cr} failed',
          message: reason,
        };
      }
      case 'cr.blocked': {
        const data = event.data as unknown as CrBlockedData;
        if (data.blockKind !== 'error') return null; // human waits → Phase 9
        return {
          type: 'blocker',
          severity: 'blocker',
          title: '{cr} blocked',
          message: `${data.reason ?? 'blocked'} — resume after fixing.`,
        };
      }
      default: {
        return null;
      }
    }
  }
}
