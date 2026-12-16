// Target chat (_plans/target-chat-and-attachments.md, phase 3): a person talks to a model about a
// target — a form draft today — the model reads it and proposes changes, and a person accepts or
// dismisses each proposed field. Nothing a target's tools do writes: the caller applies an
// accepted value through its own write path. Mounted at `/api/target-chats`.

import { z } from 'zod';

import { attachmentIdsSchema } from '../attachments.js';

export const targetChatStateSchema = z.enum(['open', 'closed']);
export type TargetChatState = z.infer<typeof targetChatStateSchema>;

// `POST /api/target-chats`: a conversation about one target, no session yet.
export const targetChatOpenBodySchema = z.object({
  type: z.string().trim().min(1).max(60),
  // What points at the target, in its type's shape.
  ref: z.unknown(),
  // The target's current state as the caller sees it (a form's values).
  state: z.unknown(),
  // A target that takes one: its description (a form's descriptor).
  descriptor: z.unknown().optional(),
  // One of the target's allowed activities; its default otherwise.
  activity: z.string().trim().min(1).max(100).optional(),
});
export type TargetChatOpenBody = z.infer<typeof targetChatOpenBodySchema>;

// `POST /api/target-chats/:id/messages`: the person's words, the target as it is now, and the
// files they attached; a new descriptor when it changed.
export const targetChatMessageBodySchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  state: z.unknown(),
  descriptor: z.unknown().optional(),
  attachmentIds: attachmentIdsSchema.optional(),
  // The client's optimistic-echo key, stored as the echo's `clientId` (02-base-conversation, A4).
  localId: z.string().min(1).max(100).optional(),
});
export type TargetChatMessageBody = z.infer<typeof targetChatMessageBodySchema>;

export const targetProposalOutcomeSchema = z.enum(['accepted', 'dismissed']);
export type TargetProposalOutcome = z.infer<typeof targetProposalOutcomeSchema>;

// `POST /api/target-chats/:id/proposals/:proposalId/decisions`: a person's decision on one field.
export const targetChatDecisionBodySchema = z.object({
  field: z.string().min(1).max(64),
  outcome: targetProposalOutcomeSchema,
  // The value applied, when the person edited it before accepting.
  value: z.unknown().optional(),
});
export type TargetChatDecisionBody = z.infer<typeof targetChatDecisionBodySchema>;

export const proposalDecisionWireSchema = z.object({
  field: z.string(),
  outcome: targetProposalOutcomeSchema,
  value: z.unknown().optional(),
  decidedBy: z.string(),
  decidedAt: z.string(),
});
export type ProposalDecisionWire = z.infer<typeof proposalDecisionWireSchema>;

export const targetProposalWireSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  // Field → proposed value.
  changes: z.record(z.string(), z.unknown()),
  rationale: z.string(),
  // The descriptor version and the values the model saw when it proposed.
  descriptorVersion: z.number().int().nullable(),
  seen: z.record(z.string(), z.unknown()),
  decisions: z.array(proposalDecisionWireSchema),
  // `decided` once every field has a decision.
  status: z.enum(['pending', 'decided']),
  createdAt: z.string(),
});
export type TargetProposalWire = z.infer<typeof targetProposalWireSchema>;

export const targetChatWireSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  customerId: z.uuid(),
  activityType: z.string(),
  agentId: z.uuid(),
  state: targetChatStateSchema,
  // The session's key (`target-chat:<id>`): what its transcript and room are named by.
  sessionKey: z.string(),
  openedBy: z.string(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
  proposals: z.array(targetProposalWireSchema),
});
export type TargetChatWire = z.infer<typeof targetChatWireSchema>;

export const TARGET_CHAT_REFUSALS = [
  'NOT_FOUND',
  'UNKNOWN_TARGET',
  'INVALID_TARGET',
  'ACTIVITY_NOT_ALLOWED',
  'NO_AGENT',
  'NOT_OPENER',
  'CLOSED',
  'NOT_A_FIELD',
  'DECIDED_OTHERWISE',
  // 12 (A2): the person lacks the permission (`ConversationAccess`), or it could not be read.
  'FORBIDDEN',
  'UNAVAILABLE',
] as const;
export type TargetChatRefusal = (typeof TARGET_CHAT_REFUSALS)[number];
