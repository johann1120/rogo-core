import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { documentOf, type TriageDocument } from '../../../core/tickets/triage-record.js';

const when = z.coerce.date();
const outcome = z.enum(['triaged', 'unsorted', 'duplicate']);
const itemRef = z.union([
  z.object({ existingId: z.string() }).strict(),
  z.object({ createdBy: z.string() }).strict(),
]);
const base = { id: z.string(), status: z.enum(['planned', 'done']) };
const create = {
  ...base,
  module: z.string(),
  devItemId: z.string().nullable(),
  draft: z.object({
    name: z.string(),
    ownerId: z.string(),
    moduleItemId: z.string(),
    type: z.string().nullable(),
    description: z.string().exactOptional(),
    productItemId: z.string().exactOptional(),
    status: z.string().exactOptional(),
  }),
};
const operation = z.discriminatedUnion('kind', [
  z.object({ ...create, kind: z.literal('create_subitem'), parentItemId: z.string() }),
  z.object({
    ...create,
    kind: z.literal('create_item'),
    parentItemId: z.null(),
    groupId: z.string(),
  }),
  z.object({ ...base, kind: z.literal('set_ticket_text'), original: z.string(), name: z.string() }),
  z.object({
    ...base,
    kind: z.literal('set_status'),
    applied: z.boolean().exactOptional(),
    label: z.string(),
  }),
  z.object({
    ...base,
    kind: z.literal('set_ticket_fields'),
    moduleItemIds: z.array(z.string()),
    productItemIds: z.array(z.string()).exactOptional(),
    severity: z.string().nullable().exactOptional(),
    type: z.string().nullable(),
  }),

  z.object({
    ...base,
    kind: z.literal('comment'),
    purpose: z.enum(['question', 'reason', 'enrichment', 'reminder', 'reply']),
    on: z.union([z.literal('ticket'), itemRef]),
    body: z.string(),
    mentionUserIds: z.array(z.string()),
    postedAt: when.nullable(),
  }),
  z.object({
    ...base,
    kind: z.literal('link'),
    remove: z.array(z.string()),
    devItems: z.array(itemRef),
  }),
  z.object({
    ...base,
    kind: z.literal('propose'),
    devItem: itemRef,
    projectId: z.string(),
    workKind: z.enum(['bug', 'request']),
    title: z.string(),
    description: z.string(),
    expected: z.string().nullable(),
    steps: z.string().nullable(),
    rationale: z.string(),
    proposalId: z.string().nullable(),
    ticketName: z.string().exactOptional(),
    moduleName: z.string().exactOptional(),
    summary: z.string().exactOptional(),
  }),
]);
export const documentSchema = z.object({
  pendingDone: z.object({ label: z.string(), operationId: z.string() }).nullable().exactOptional(),
  state: z.enum(['planned', 'triaged', 'unsorted', 'duplicate']),
  outcome,
  round: z.number().int().min(0),
  plannedAt: when,
  operations: z.array(operation),
  questionRounds: z.array(z.object({ askedAt: when, remindedAt: when.nullable() })),
  lastReplyAt: when.nullable(),
  devItems: z.array(
    z.object({
      id: z.string(),
      projectLabel: z.string().nullable(),
      created: z.boolean(),
    }),
  ),
});

const iso = (value: Date | null) => value?.toISOString() ?? null;
export function storedOf(document: TriageDocument): Prisma.InputJsonValue {
  const plain = documentOf(document);
  const stored: unknown = {
    ...plain,
    plannedAt: plain.plannedAt.toISOString(),
    operations: plain.operations.map((operation) =>
      operation.kind === 'comment'
        ? {
            ...operation,
            mentionUserIds: [...operation.mentionUserIds],
            postedAt: iso(operation.postedAt),
          }
        : structuredClone(operation),
    ),
    questionRounds: plain.questionRounds.map((round) => ({
      askedAt: round.askedAt.toISOString(),
      remindedAt: iso(round.remindedAt),
    })),
    lastReplyAt: iso(plain.lastReplyAt),
    devItems: plain.devItems.map((item) => ({ ...item })),
  };
  return stored as Prisma.InputJsonValue;
}
