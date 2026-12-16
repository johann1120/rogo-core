// Phase 9 — mirrors the Phase 1 Notification Prisma model, finally wired
// (P9-D4). The agents write notifications as a side effect of opening a
// ticket; the read routes power a minimal inbox surface. The full
// notification center is Phase 10.

export type NotificationType =
  | 'human_input_needed'
  | 'review_requested'
  | 'blocker'
  | 'workflow_complete'
  | 'info';

export type NotificationSeverity = 'info' | 'warning' | 'error' | 'blocker';

export interface NotificationRow {
  id: string;
  changeRequestId: string | null;
  recipientUserId: string;
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  message: string | null;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

export interface CreateNotificationInput {
  changeRequestId: string | null;
  recipientUserId: string;
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  message?: string | null;
}

export interface ListNotificationsOptions {
  unreadOnly?: boolean;
  limit?: number;
}

// Wire shape shared by the inbox routes and the live `notification.created`
// push, so the browser reduces a live row identically to a fetched one.
export function serialiseNotification(n: NotificationRow): Record<string, unknown> {
  return {
    id: n.id,
    changeRequestId: n.changeRequestId,
    recipientUserId: n.recipientUserId,
    type: n.type,
    severity: n.severity,
    title: n.title,
    message: n.message,
    isRead: n.isRead,
    readAt: n.readAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
  };
}
