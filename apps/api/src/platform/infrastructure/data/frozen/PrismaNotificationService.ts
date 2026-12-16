// Prisma adapter for INotificationService. The Phase 1 Notification model is
// finally wired (P9-D4); the agents write via `create`, the read routes power
// a minimal inbox surface.

import type { PrismaClient } from '@prisma/client';

import type {
  CreateNotificationInput,
  ListNotificationsOptions,
  NotificationRow,
  NotificationSeverity,
  NotificationType,
} from '../../../core/domain/notification.js';
import {
  type INotificationService,
  pushNotificationCreated,
} from '../../../core/ports/NotificationService.port.js';

interface Row {
  id: string;
  changeRequestId: string | null;
  recipientUserId: string;
  type: string;
  severity: string;
  title: string;
  message: string | null;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

function mapRow(row: Row): NotificationRow {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    recipientUserId: row.recipientUserId,
    type: row.type as NotificationType,
    severity: row.severity as NotificationSeverity,
    title: row.title,
    message: row.message,
    isRead: row.isRead,
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

export class PrismaNotificationService implements INotificationService {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: CreateNotificationInput): Promise<NotificationRow> {
    const row = await this.prisma.notification.create({
      data: {
        changeRequestId: input.changeRequestId,
        recipientUserId: input.recipientUserId,
        type: input.type,
        severity: input.severity,
        title: input.title,
        message: input.message ?? null,
      },
    });
    const mapped = mapRow(row);
    pushNotificationCreated(mapped);
    return mapped;
  }

  async listForUser(userId: string, opts?: ListNotificationsOptions): Promise<NotificationRow[]> {
    const rows = await this.prisma.notification.findMany({
      where: { recipientUserId: userId, ...(opts?.unreadOnly === true && { isRead: false }) },
      orderBy: { createdAt: 'desc' },
      take: opts?.limit ?? 50,
    });
    return rows.map((r) => mapRow(r));
  }

  async markRead(id: string): Promise<void> {
    await this.prisma.notification.update({
      where: { id },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllRead(userId: string): Promise<number> {
    const res = await this.prisma.notification.updateMany({
      where: { recipientUserId: userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return res.count;
  }

  async unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({
      where: { recipientUserId: userId, isRead: false },
    });
  }
}
