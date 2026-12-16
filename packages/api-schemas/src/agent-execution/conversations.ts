// The base conversation's routes, `/api/conversations/:id/…` (_plans/mvp-rework/02-base-conversation.md,
// A4): one route set for every purpose. The echo key is `localId` (stored as the event's `clientId`);
// a REST `clientId` would mean the organisation's client.

import { z } from 'zod';

import { ownerAnswerItemSchema } from '../change-requests/intake/assessment.js';
import { attachmentIdsSchema } from '../work-tracking/attachments.js';

export const conversationMessageBodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  localId: z.string().min(1).max(100).optional(),
  attachmentIds: attachmentIdsSchema.optional(),
  priority: z.enum(['now', 'next']).optional(),
  // The purpose's own context (target chat: the form's state and descriptor), checked by it.
  context: z.unknown().optional(),
});
export type ConversationMessageBody = z.infer<typeof conversationMessageBodySchema>;

// Empty `answers` skips the batch: every open question is answered `Skipped: <skipReason>`.
export const conversationAnswerBodySchema = z.object({
  batchRefId: z.string().min(1).max(200),
  answers: z.array(ownerAnswerItemSchema).max(50),
  skipReason: z.string().max(2000).optional(),
});
export type ConversationAnswerBody = z.infer<typeof conversationAnswerBodySchema>;

export const conversationViewSchema = z.object({
  id: z.string(),
  purpose: z.string(),
  type: z.string().nullable(),
  ref: z.unknown(),
  customerId: z.string().nullable(),
  openedBy: z.string().nullable(),
  state: z.enum(['open', 'closed']),
  sessionKey: z.string(),
  live: z.boolean(),
});
export type ConversationViewWire = z.infer<typeof conversationViewSchema>;

// What the asking person may do in a conversation (_plans/mvp-rework/12-authorize-by-permissions.md,
// A4): `GET /api/conversations/:id/access`. Booleans only — the web never decides by a permission's
// name. `tools` (`<toolset>.<tool>` → may click its card) is filled with the act cards (12 B5).
export const conversationAccessSchema = z.object({
  read: z.boolean(),
  write: z.boolean(),
  stepIn: z.boolean(),
  tools: z.record(z.string(), z.boolean()),
  // The asking person's own id, so a page says "you" of their own decisions (an act's card, 11).
  you: z.string().optional(),
});
export type ConversationAccessWire = z.infer<typeof conversationAccessSchema>;

export const deliverOutcomeSchema = z.enum([
  'sent',
  'held',
  'stored',
  'reopening',
  'duplicate',
  'parked',
]);
export const answerOutcomeSchema = z.enum(['delivered', 'stored', 'waiting', 'reopening']);
export type DeliverOutcome = z.infer<typeof deliverOutcomeSchema>;
export type AnswerOutcome = z.infer<typeof answerOutcomeSchema>;
