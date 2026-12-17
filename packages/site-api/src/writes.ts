import { z } from 'zod';
import { siteAreaSchema } from './areas.js';
import {
  siteFileSchema,
  siteNoteSchema,
  siteRequestDetailSchema,
  siteSeveritySchema,
} from './requests.js';
import { sitePlaceQuerySchema } from './settings.js';

export const siteOpIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[\w-]+$/);

export const SITE_REASONS = [
  'operation_reused',
  'project_required',
  'stale_version',
  'area_level_closed',
  'area_in_use',
  'name_taken',
  'not_orderable',
  'order_loop',
  'partial_answers',
  'unknown_choice',
  'file_too_large',
  'file_type',
  'too_many_files',
] as const;
export type SiteReason = (typeof SITE_REASONS)[number];

export const SITE_TITLE_MAX = 255;
export const SITE_TEXT_MAX = 20_000;
export const SITE_NOTE_MAX = 10_000;
export const SITE_REQUEST_AREAS_MAX = 20;
export const SITE_FILE_MAX_BYTES = 10 * 1024 * 1024;

const title = z.string().trim().min(1).max(SITE_TITLE_MAX);

export const siteCreateRequestBodySchema = z.object({
  opId: siteOpIdSchema,
  kind: z.enum(['request', 'bug', 'idea']),
  title,
  text: z.string().max(SITE_TEXT_MAX).default(''),
  projectId: z.uuid().optional(),
  areaIds: z.array(z.uuid()).max(SITE_REQUEST_AREAS_MAX).default([]),
  severity: siteSeveritySchema.optional(),
  expected: z.string().trim().min(1).max(SITE_TEXT_MAX).optional(),
});
export type SiteCreateRequestBody = z.infer<typeof siteCreateRequestBodySchema>;
export const siteEditRequestBodySchema = siteCreateRequestBodySchema
  .pick({ opId: true, title: true })
  .extend({
    version: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(SITE_TEXT_MAX),
    areaIds: z.array(z.uuid()).max(SITE_REQUEST_AREAS_MAX),
  });
export type SiteEditRequestBody = z.infer<typeof siteEditRequestBodySchema>;
export const siteCreatedRequestReplySchema = z.object({ data: siteRequestDetailSchema });

export const siteAddNoteBodySchema = z.object({
  opId: siteOpIdSchema,
  text: z.string().trim().min(1).max(SITE_NOTE_MAX),
});
export type SiteAddNoteBody = z.infer<typeof siteAddNoteBodySchema>;
export const siteNoteReplySchema = z.object({ data: siteNoteSchema });

export const siteAddFileQuerySchema = sitePlaceQuerySchema.extend({
  name: z.string().trim().min(1).max(255),
  contentType: z.string().min(1).max(120),
});
export type SiteAddFileQuery = z.infer<typeof siteAddFileQuerySchema>;
export const siteFileReplySchema = z.object({ data: siteFileSchema });

export const siteCreateAreaBodySchema = z.object({
  opId: siteOpIdSchema,
  name: title,
  parentId: z.uuid().nullable().default(null),
  parentVersion: z.number().int().min(0).optional(),
});
export type SiteCreateAreaBody = z.infer<typeof siteCreateAreaBodySchema>;

const areaChange = { opId: siteOpIdSchema, version: z.number().int().min(0) };
export const siteRenameAreaBodySchema = z.object({ ...areaChange, name: title });
export type SiteRenameAreaBody = z.infer<typeof siteRenameAreaBodySchema>;
export const siteMoveAreaBodySchema = z.object({ ...areaChange, parentId: z.uuid().nullable() });
export type SiteMoveAreaBody = z.infer<typeof siteMoveAreaBodySchema>;
export const siteArchiveAreaBodySchema = z.object({ ...areaChange, archived: z.boolean() });
export type SiteArchiveAreaBody = z.infer<typeof siteArchiveAreaBodySchema>;
export const siteAreaReplySchema = z.object({ data: siteAreaSchema });

export const siteOrderBodySchema = z.object({ opId: siteOpIdSchema, afterId: z.uuid() });
export type SiteOrderBody = z.infer<typeof siteOrderBodySchema>;

export const siteQuestionChoiceSchema = z.object({
  id: z.string(),
  label: z.string(),
  detail: z.string().nullable(),
});
export type SiteQuestionChoice = z.infer<typeof siteQuestionChoiceSchema>;

export const siteRequestQuestionSchema = z.object({
  id: z.string(),
  source: z.enum(['intake', 'delivery']),
  text: z.string(),
  why: z.string().nullable(),
  choices: z.array(siteQuestionChoiceSchema),
  askedAt: z.string(),
});
export type SiteRequestQuestion = z.infer<typeof siteRequestQuestionSchema>;

export const siteRequestQuestionsSchema = z.object({
  version: z.string(),
  questions: z.array(siteRequestQuestionSchema),
});
export type SiteRequestQuestions = z.infer<typeof siteRequestQuestionsSchema>;
export const siteRequestQuestionsReplySchema = z.object({ data: siteRequestQuestionsSchema });

export const SITE_ANSWER_MAX = 4000;
export const SITE_QUESTIONS_MAX = 20;

export const siteQuestionAnswerSchema = z
  .object({
    questionId: z.string().min(1).max(80),
    choiceId: z.string().min(1).max(40).optional(),
    text: z.string().trim().min(1).max(SITE_ANSWER_MAX).optional(),
  })
  .refine((answer) => (answer.choiceId === undefined) !== (answer.text === undefined), {
    message: 'an answer is a choice or text',
  });
export type SiteQuestionAnswer = z.infer<typeof siteQuestionAnswerSchema>;

export const siteQuestionAnswersBodySchema = z.object({
  opId: siteOpIdSchema,
  version: z.string().min(1).max(80),
  answers: z.array(siteQuestionAnswerSchema).min(1).max(SITE_QUESTIONS_MAX),
});
export type SiteQuestionAnswersBody = z.infer<typeof siteQuestionAnswersBodySchema>;
