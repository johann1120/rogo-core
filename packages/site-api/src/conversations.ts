import { z } from 'zod';
import { knownOnly } from './known.js';
import { sitePlaceQuerySchema } from './settings.js';

export const SITE_MESSAGE_MAX = 20_000;
export const SITE_CONVERSATION_EVENTS_PAGE = 200;

export const siteConversationSubjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('product') }),
  z.object({ kind: z.literal('area'), id: z.string() }),
  z.object({ kind: z.literal('request'), id: z.string() }),
]);
export type SiteConversationSubject = z.infer<typeof siteConversationSubjectSchema>;

export const siteConversationStateSchema = z.enum([
  'thinking',
  'working',
  'waiting_for_you',
  'ended',
]);
export type SiteConversationState = z.infer<typeof siteConversationStateSchema>;

export const siteConversationSchema = z.object({
  id: z.string(),
  subject: siteConversationSubjectSchema,
  title: z.string(),
  state: siteConversationStateSchema,
  startedAt: z.string(),
  lastActivityAt: z.string(),
});
export type SiteConversation = z.infer<typeof siteConversationSchema>;

const placed = { seq: z.number().int().positive(), at: z.string() };

export const siteQuestionSchema = z.object({
  id: z.string(),
  text: z.string(),
  choices: z.array(z.object({ id: z.string(), label: z.string() })),
});
export type SiteQuestion = z.infer<typeof siteQuestionSchema>;

export const siteAnswerSchema = z.object({
  questionId: z.string().min(1).max(200),
  choiceId: z.string().min(1).max(200).optional(),
  text: z.string().max(4000).optional(),
});
export type SiteAnswer = z.infer<typeof siteAnswerSchema>;

export const siteProposalOutcomeSchema = z.enum([
  'accepted',
  'dismissed',
  'undone',
  'expired',
  'failed',
]);
export type SiteProposalOutcome = z.infer<typeof siteProposalOutcomeSchema>;

const change = z.enum(['added', 'changed', 'removed', 'moved', 'unchanged']);
const region = z.object({
  label: z.string().max(40),
  layout: z.enum(['row', 'column']),
  change,
  note: z.string().max(60).optional(),
  items: z
    .array(
      z.object({
        label: z.string().max(50),
        type: z.enum([
          'text',
          'heading',
          'button',
          'link',
          'chip',
          'input',
          'list',
          'icon',
          'meta',
          'image',
        ]),
        change,
        note: z.string().max(60).optional(),
      }),
    )
    .max(8),
});
const comparison = z.object({
  title: z.string().max(80),
  surface: z.string().max(80),
  why: z.string().max(120),
  before: z.array(region).min(1).max(8),
  after: z.array(region).min(1).max(8),
});

export const siteConversationEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...placed,
    type: z.literal('message'),
    id: z.string(),
    text: z.string(),
    clientId: z.string().optional(),
  }),
  z.object({
    ...placed,
    type: z.literal('answer'),
    comparison: comparison.optional(),
    id: z.string(),
    text: z.string(),
  }),
  z.object({
    ...placed,
    type: z.literal('image'),
    id: z.string(),
    fileId: z.string(),
    label: z.string(),
  }),
  z.object({
    ...placed,
    type: z.literal('question'),
    id: z.string(),
    questions: z.array(siteQuestionSchema),
  }),
  z.object({
    ...placed,
    type: z.literal('question.answered'),
    id: z.string(),
    answers: z.array(siteAnswerSchema),
    complete: z.boolean(),
  }),
  z.object({
    ...placed,
    type: z.literal('proposal'),
    id: z.string(),
    summary: z.string(),
    reason: z.string(),
    before: z.string().optional(),
    after: z.string().optional(),
  }),
  z.object({
    ...placed,
    type: z.literal('proposal.decided'),
    id: z.string(),
    outcome: siteProposalOutcomeSchema,
  }),
  z.object({ ...placed, type: z.literal('proposal.undoable'), id: z.string() }),
  z.object({ ...placed, type: z.literal('state'), state: siteConversationStateSchema }),
]);
export type SiteConversationEvent = z.infer<typeof siteConversationEventSchema>;

export const siteConversationOpenBodySchema = z.object({ subject: siteConversationSubjectSchema });
export type SiteConversationOpenBody = z.infer<typeof siteConversationOpenBodySchema>;

export const siteConversationReplySchema = z.object({ data: siteConversationSchema });
export const siteConversationsReplySchema = z.object({
  data: z.object({ conversations: z.array(siteConversationSchema) }),
});

export const siteMessageBodySchema = z.object({
  clientId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(SITE_MESSAGE_MAX),
});
export type SiteMessageBody = z.infer<typeof siteMessageBodySchema>;

export const siteMessageReplySchema = z.object({
  data: z.object({ outcome: z.enum(['sent', 'duplicate']) }),
});

export const siteAnswersBodySchema = z.object({
  questionId: z.string().min(1).max(200),
  answers: z.array(siteAnswerSchema).min(1).max(10),
});
export type SiteAnswersBody = z.infer<typeof siteAnswersBodySchema>;

export const siteDoneReplySchema = z.object({ data: z.object({ done: z.boolean() }) });

export const siteConversationEventsQuerySchema = sitePlaceQuerySchema.extend({
  after: z.coerce.number().int().nonnegative().optional(),
});
export type SiteConversationEventsQuery = z.infer<typeof siteConversationEventsQuerySchema>;

export const siteConversationEventsSchema = z.object({
  events: knownOnly(siteConversationEventSchema),
  cursor: z.number().int().nonnegative(),
  more: z.boolean(),
  state: siteConversationStateSchema,
});
export type SiteConversationEvents = z.infer<typeof siteConversationEventsSchema>;

export const siteConversationEventsReplySchema = z.object({ data: siteConversationEventsSchema });
