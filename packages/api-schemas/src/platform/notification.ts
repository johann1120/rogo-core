import { z } from 'zod';

// Phase 9 — minimal inbox wire shapes (P9-D4). No create body — notifications
// are produced server-side by the agents.

export const notificationSchema = z.object({
  id: z.uuid(),
  changeRequestId: z.uuid().nullable(),
  recipientUserId: z.string(),
  type: z.string(),
  severity: z.enum(['info', 'warning', 'error', 'blocker']),
  title: z.string(),
  message: z.string().nullable(),
  isRead: z.boolean(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationsQuerySchema = z.object({
  unreadOnly: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;

export const unreadCountSchema = z.object({
  count: z.number().int().nonnegative(),
});
export type UnreadCount = z.infer<typeof unreadCountSchema>;
