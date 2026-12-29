import { type NotificationRow, serialiseNotification } from './domain/notification.js';
import { getNotificationService } from './ports/NotificationService.port.js';

const MOST = 200;

export async function readInbox(
  userId: string,
  {
    unreadOnly = false,
    limit = 50,
  }: { unreadOnly?: boolean | undefined; limit?: number | undefined },
): Promise<{ unread: number; notifications: Record<string, unknown>[] }> {
  const service = getNotificationService();
  const [unread, rows] = await Promise.all([
    service.unreadCount(userId),
    service.listForUser(userId, { unreadOnly, limit }),
  ]);
  return { unread, notifications: rows.map((row: NotificationRow) => serialiseNotification(row)) };
}

export async function markInboxRead(
  userId: string,
  notificationId: string | undefined,
): Promise<{ marked: number } | null> {
  const service = getNotificationService();
  if (notificationId === undefined) return { marked: await service.markAllRead(userId) };
  const unread = await service.listForUser(userId, { unreadOnly: true, limit: MOST });
  if (unread.some((row) => row.id === notificationId)) {
    await service.markRead(notificationId);
    return { marked: 1 };
  }
  const all = await service.listForUser(userId, { limit: MOST });
  return all.some((row) => row.id === notificationId) ? { marked: 0 } : null;
}
