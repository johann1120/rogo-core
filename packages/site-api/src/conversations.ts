import { z } from 'zod';
import { knownOnly } from './known.js';
import { siteFileSchema } from './requests.js';
import { sitePlaceQuerySchema } from './settings.js';

export const SITE_MESSAGE_MAX = 20_000;
export const SITE_CONVERSATION_EVENTS_PAGE = 200;

export const SITE_MESSAGE_FILES_MAX = 10;
export const SITE_AGENT_FILE_MAX_BYTES = 1024 * 1024;

export const siteAgentFileFormatSchema = z.enum(['markdown', 'csv', 'html', 'docx', 'pdf', 'xlsx']);
export type SiteAgentFileFormat = z.infer<typeof siteAgentFileFormatSchema>;

export const siteAgentFileSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  format: siteAgentFileFormatSchema,
  version: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
});
export type SiteAgentFile = z.infer<typeof siteAgentFileSchema>;

export const siteConversationFileSchema = siteAgentFileSchema.extend({
  at: z.string(),
  versions: z.array(
    z.object({
      id: z.string(),
      version: z.number().int().positive(),
      bytes: z.number().int().nonnegative(),
      at: z.string(),
    }),
  ),
});
export type SiteConversationFile = z.infer<typeof siteConversationFileSchema>;

export const siteConversationFilesReplySchema = z.object({
  data: z.object({ files: z.array(siteConversationFileSchema) }),
});

const threadFile = {
  id: z.string(),
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  from: z.enum(['person', 'agent']),
  at: z.string(),
};

export const siteThreadFileSchema = z.discriminatedUnion('kind', [
  z.object({
    ...threadFile,
    kind: z.literal('document'),
    key: z.string(),
    format: siteAgentFileFormatSchema,
    version: z.number().int().positive(),
    versions: z.array(
      z.object({
        id: z.string(),
        version: z.number().int().positive(),
        bytes: z.number().int().nonnegative(),
        at: z.string(),
      }),
    ),
  }),
  z.object({ ...threadFile, kind: z.literal('upload'), contentType: z.string() }),
  z.object({ ...threadFile, kind: z.literal('image'), label: z.string() }),
  z.object({ ...threadFile, kind: z.literal('mockup'), title: z.string() }),
]);
export type SiteThreadFile = z.infer<typeof siteThreadFileSchema>;

export const siteThreadFilesReplySchema = z.object({
  data: z.object({ files: z.array(siteThreadFileSchema) }),
});

export const siteConversationUploadQuerySchema = z.object({
  name: z.string().trim().min(1).max(255),
  contentType: z.string().min(1).max(120),
});
export type SiteConversationUploadQuery = z.infer<typeof siteConversationUploadQuerySchema>;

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
  current: z.boolean().optional(),
  name: z.string().optional(),
  pinned: z.boolean().optional(),
});
export type SiteConversation = z.infer<typeof siteConversationSchema>;

export const SITE_CONVERSATION_NAME_MAX = 80;
export const SITE_CONVERSATION_QUERY_MAX = 100;

export const siteConversationUpdateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(SITE_CONVERSATION_NAME_MAX).nullable().optional(),
    pinned: z.boolean().optional(),
  })
  .refine((body) => body.name !== undefined || body.pinned !== undefined, {
    message: 'Send a name or pinned.',
  });
export type SiteConversationUpdateBody = z.infer<typeof siteConversationUpdateBodySchema>;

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

export const SITE_WORK_ACTIVITY_ROWS_MAX = 500;
export const SITE_WORK_ACTIVITY_WHAT_MAX = 120;
export const siteWorkActivitySizeSchema = z.enum(['S', 'M', 'L']);
export type SiteWorkActivitySize = z.infer<typeof siteWorkActivitySizeSchema>;
export const siteWorkActivityRowSchema = z.object({
  person: z.string().max(200),
  at: z.iso.datetime({ offset: true }),
  what: z.string().max(SITE_WORK_ACTIVITY_WHAT_MAX),
  size: siteWorkActivitySizeSchema,
  request: z.string().max(40).optional(),
  requestedBy: z.string().max(200).optional(),
});
export type SiteWorkActivityRow = z.infer<typeof siteWorkActivityRowSchema>;
export const siteWorkActivityTotalSchema = z.object({
  person: z.string().max(200),
  changes: z.number().int().nonnegative(),
  S: z.number().int().nonnegative(),
  M: z.number().int().nonnegative(),
  L: z.number().int().nonnegative(),
});
export type SiteWorkActivityTotal = z.infer<typeof siteWorkActivityTotalSchema>;
export const siteWorkActivitySchema = z.object({
  title: z.string().max(80),
  since: z.iso.datetime({ offset: true }),
  until: z.iso.datetime({ offset: true }),
  rows: z.array(siteWorkActivityRowSchema).max(SITE_WORK_ACTIVITY_ROWS_MAX),
  totals: z.array(siteWorkActivityTotalSchema).max(SITE_WORK_ACTIVITY_ROWS_MAX),
  cut: z.number().int().nonnegative(),
});
export type SiteWorkActivity = z.infer<typeof siteWorkActivitySchema>;

export const SITE_DIAGRAM_SOURCE_MAX = 20_000;
export const siteImagePayloadSchema = z.object({
  fileId: z.uuid(),
  label: z.string().trim().max(200),
});

export const siteDiagramKindSchema = z.enum([
  'flowchart',
  'sequence',
  'state',
  'class',
  'er',
  'timeline',
  'mindmap',
  'journey',
  'gantt',
]);
export type SiteDiagramKind = z.infer<typeof siteDiagramKindSchema>;
export const siteDiagramSchema = z.object({
  title: z.string().max(80),
  kind: siteDiagramKindSchema,
  source: z.string().min(1).max(SITE_DIAGRAM_SOURCE_MAX),
});
export type SiteDiagram = z.infer<typeof siteDiagramSchema>;

export const siteMockupSchema = z.object({
  fileId: z.uuid(),
  title: z.string().min(1).max(80),
});
export type SiteMockup = z.infer<typeof siteMockupSchema>;

export const siteConversationEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...placed,
    type: z.literal('message'),
    id: z.string(),
    text: z.string(),
    clientId: z.string().optional(),
    viewing: z.array(z.string()).optional(),
    files: z.array(siteFileSchema).optional(),
  }),
  z.object({
    ...placed,
    type: z.literal('answer'),
    comparison: comparison.optional(),
    activity: siteWorkActivitySchema.optional(),
    diagram: siteDiagramSchema.optional(),
    mockup: siteMockupSchema.optional(),
    summarised: z.object({ upToSeq: z.number().int().nonnegative() }).optional(),
    file: siteAgentFileSchema.optional(),
    notAnswered: z.literal(true).optional(),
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
export const SITE_CONVERSATIONS_PAGE = 50;
export const siteConversationsQuerySchema = sitePlaceQuerySchema.extend({
  before: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,400}$/)
    .optional(),
  q: z.string().trim().min(1).max(SITE_CONVERSATION_QUERY_MAX).optional(),
});
export type SiteConversationsQuery = z.infer<typeof siteConversationsQuerySchema>;
export const siteConversationsReplySchema = z.object({
  data: z.object({
    conversations: z.array(siteConversationSchema),
    older: z.string().nullable().optional(),
    pinned: z.array(siteConversationSchema).optional(),
  }),
});

export const SITE_VIEWING_MAX = 3;
export const siteViewingSchema = z.object({
  kind: z.enum(['area', 'request']),
  id: z.string().min(1).max(100),
});
export type SiteViewing = z.infer<typeof siteViewingSchema>;

export const siteMessageBodySchema = z.object({
  clientId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(SITE_MESSAGE_MAX),
  viewing: z.array(siteViewingSchema).max(SITE_VIEWING_MAX).optional(),
  fileIds: z.array(z.uuid()).max(SITE_MESSAGE_FILES_MAX).optional(),
  priority: z.enum(['now', 'next']).optional(),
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
