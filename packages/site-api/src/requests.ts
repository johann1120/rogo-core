import { z } from 'zod';
import { siteRequestComponentSchema } from './components.js';
import { siteRequestControlsSchema } from './controls.js';
import { siteStatusSchema } from './progress.js';

export const siteAuthorSchema = z.object({
  id: z.string(),
  name: z.string(),
  me: z.boolean(),
});
export type SiteAuthor = z.infer<typeof siteAuthorSchema>;

export const siteRequestKindSchema = z.enum(['request', 'bug', 'idea']);
export type SiteRequestKind = z.infer<typeof siteRequestKindSchema>;

export const siteSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);

export const siteRequestSchema = z.object({
  id: z.string(),
  version: z.string().optional(),
  number: z.string().nullable(),
  kind: siteRequestKindSchema,
  title: z.string(),
  text: z.string(),
  expected: z.string().optional(),
  severity: siteSeveritySchema.optional(),
  createdBy: siteAuthorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  doneAt: z.string().nullable(),
  areaIds: z.array(z.string()),
  projectIds: z.array(z.string()),
  components: z.array(siteRequestComponentSchema).optional(),
  status: siteStatusSchema,
});
export type SiteRequest = z.infer<typeof siteRequestSchema>;

export const siteNoteSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdBy: siteAuthorSchema,
  createdAt: z.string(),
});
export type SiteNote = z.infer<typeof siteNoteSchema>;

export const siteFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  contentType: z.string(),
  bytes: z.number().int(),
  createdAt: z.string(),
});
export type SiteFile = z.infer<typeof siteFileSchema>;

export const siteRequestDetailSchema = siteRequestSchema.extend({
  notes: z.array(siteNoteSchema),
  files: z.array(siteFileSchema),
  controls: siteRequestControlsSchema.optional(),
});
export type SiteRequestDetail = z.infer<typeof siteRequestDetailSchema>;

export const SITE_DONE_DAYS = 90;
export const SITE_DONE_PAGE = 50;
export const SITE_DONE_PAGE_MAX = 100;

export const siteRequestsQuerySchema = z.object({
  project: z.string().optional(),
  done: z
    .string()
    .regex(/^before:[\w-]{1,200}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(SITE_DONE_PAGE_MAX).optional(),
});
export type SiteRequestsQuery = z.infer<typeof siteRequestsQuerySchema>;

export const siteRequestsSchema = z.object({
  requests: z.array(siteRequestSchema),
  olderDone: z.string().nullable(),
});
export type SiteRequests = z.infer<typeof siteRequestsSchema>;

export const siteRequestsReplySchema = z.object({ data: siteRequestsSchema });
export const siteRequestReplySchema = z.object({ data: siteRequestDetailSchema });

export const SITE_RELATED_IDS_MAX = 20;
export const SITE_SIMILAR_TEXT_MAX = 2000;

export const siteRequestSummarySchema = z.object({
  id: z.string(),
  number: z.string().nullable(),
  kind: siteRequestKindSchema,
  title: z.string(),
  doneAt: z.string().nullable(),
  status: siteStatusSchema.optional(),
});
export type SiteRequestSummary = z.infer<typeof siteRequestSummarySchema>;

export const siteSimilarRequestSchema = siteRequestSummarySchema.extend({ reason: z.string() });
export type SiteSimilarRequest = z.infer<typeof siteSimilarRequestSchema>;

export const siteSimilarQuerySchema = z.object({
  project: z.string().optional(),
  text: z.string().trim().min(1).max(SITE_SIMILAR_TEXT_MAX),
});
export type SiteSimilarQuery = z.infer<typeof siteSimilarQuerySchema>;

export const siteSimilarReplySchema = z.object({
  data: z.object({ similar: z.array(siteSimilarRequestSchema) }),
});

export const siteRelatedBodySchema = z.object({
  ids: z.array(z.uuid()).min(1).max(SITE_RELATED_IDS_MAX),
});
export type SiteRelatedBody = z.infer<typeof siteRelatedBodySchema>;

export const siteRelatedSchema = z.object({
  id: z.string(),
  similar: z.array(siteSimilarRequestSchema),
  inFlight: z.array(siteRequestSummarySchema),
});
export type SiteRelated = z.infer<typeof siteRelatedSchema>;

export const siteRelatedReplySchema = z.object({
  data: z.object({ related: z.array(siteRelatedSchema) }),
});
