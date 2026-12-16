import { getLogger } from '../../../logger.js';
import { getRealtimeBroadcaster } from '../../../shared/core/ports/RealtimeBroadcaster.port.js';
import {
  type CreateNotificationInput,
  type ListNotificationsOptions,
  type NotificationRow,
  serialiseNotification,
} from '../domain/notification.js';

export interface INotificationService {
  create(input: CreateNotificationInput): Promise<NotificationRow>;
  listForUser(userId: string, opts?: ListNotificationsOptions): Promise<NotificationRow[]>;
  markRead(id: string): Promise<void>;
  // Phase 10 — bulk mark-read for the inbox's "Mark all read"; returns count.
  markAllRead(userId: string): Promise<number>;
  unreadCount(userId: string): Promise<number>;
}

// Phase 10 — every create() pushes the new row to the recipient's user room so
// the inbox/bell update live (P10-D11). Best-effort: a missing/unwired
// broadcaster (e.g. a context with no realtime layer) must not fail the write.
export function pushNotificationCreated(row: NotificationRow): void {
  try {
    getRealtimeBroadcaster().broadcastToUser(
      row.recipientUserId,
      'notification.created',
      serialiseNotification(row),
    );
  } catch (error) {
    // No realtime layer wired here: the push is skipped.
    getLogger().debug({ err: error }, 'notification.push.skipped');
  }
}

let _impl: INotificationService | undefined;

export function registerNotificationService(impl: INotificationService): void {
  _impl = impl;
}

export function getNotificationService(): INotificationService {
  if (!_impl) {
    throw new Error('INotificationService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetNotificationService(): void {
  _impl = undefined;
}
