// In-memory INotificationService.

import type {
  CreateNotificationInput,
  ListNotificationsOptions,
  NotificationRow,
} from '../../../../platform/core/domain/notification.js';
import {
  type INotificationService,
  pushNotificationCreated,
} from '../../../../platform/core/ports/NotificationService.port.js';

import { fakeUuid, type InMemoryStore } from './store.js';

export class FakeNotificationService implements INotificationService {
  constructor(private readonly store: InMemoryStore) {}

  async create(input: CreateNotificationInput): Promise<NotificationRow> {
    const id = fakeUuid();
    const row: NotificationRow = {
      id,
      changeRequestId: input.changeRequestId,
      recipientUserId: input.recipientUserId,
      type: input.type,
      severity: input.severity,
      title: input.title,
      message: input.message ?? null,
      isRead: false,
      readAt: null,
      createdAt: new Date(),
    };
    this.store.notifications.set(id, row);
    pushNotificationCreated(row);
    return row;
  }

  async listForUser(userId: string, opts?: ListNotificationsOptions): Promise<NotificationRow[]> {
    const limit = opts?.limit ?? 50;
    return [...this.store.notifications.values()]
      .filter((n) => n.recipientUserId === userId && (!opts?.unreadOnly || !n.isRead))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async markRead(id: string): Promise<void> {
    const n = this.store.notifications.get(id);
    if (n && !n.isRead) {
      n.isRead = true;
      n.readAt = new Date();
    }
  }

  async markAllRead(userId: string): Promise<number> {
    let count = 0;
    for (const n of this.store.notifications.values()) {
      if (n.recipientUserId === userId && !n.isRead) {
        n.isRead = true;
        n.readAt = new Date();
        count++;
      }
    }
    return count;
  }

  async unreadCount(userId: string): Promise<number> {
    return [...this.store.notifications.values()].filter(
      (n) => n.recipientUserId === userId && !n.isRead,
    ).length;
  }
}
