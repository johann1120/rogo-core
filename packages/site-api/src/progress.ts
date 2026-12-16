import { z } from 'zod';

export const SITE_STATION_IDS = [
  'intake',
  'queued',
  'design',
  'design_review',
  'plan',
  'plan_review',
  'build',
  'final_review',
  'done',
] as const;
export const siteStationIdSchema = z.enum(SITE_STATION_IDS);
export type SiteStationId = z.infer<typeof siteStationIdSchema>;

export const siteStationSchema = z.object({ id: siteStationIdSchema, name: z.string() });
export type SiteStation = z.infer<typeof siteStationSchema>;

export const siteStationStateSchema = z.enum(['done', 'current', 'ahead', 'skipped']);
export type SiteStationState = z.infer<typeof siteStationStateSchema>;

export const siteReleasedSchema = z.object({
  state: z.enum(['released', 'not_released', 'unavailable']),
  at: z.string().nullable(),
});
export type SiteReleased = z.infer<typeof siteReleasedSchema>;

export const siteStatusSchema = z.object({
  bucket: z.enum(['not_started', 'in_flight', 'done']),
  label: z.string(),
  station: siteStationIdSchema.nullable(),
  waitingOn: z.enum(['delivery', 'you']).nullable(),
  changedAt: z.string().nullable(),
  sentence: z.string(),
  stations: z.array(z.object({ id: siteStationIdSchema, state: siteStationStateSchema })),
  released: siteReleasedSchema,
  computedAt: z.string(),
  upToDate: z.boolean(),
});
export type SiteStatus = z.infer<typeof siteStatusSchema>;

export const siteActivitySchema = z.object({
  name: z.string(),
  outcome: z.enum(['running', 'done', 'skipped', 'failed']),
  happened: z.string(),
  decided: z.string(),
  next: z.string(),
  means: z.string(),
  finishedAt: z.string().nullable(),
  rounds: z.number().int(),
  sideBySide: z.boolean(),
});
export type SiteActivity = z.infer<typeof siteActivitySchema>;

export const siteWorkflowStationSchema = siteStationSchema.extend({
  state: siteStationStateSchema,
  activities: z.array(siteActivitySchema),
  summary: z.string().optional(),
});
export type SiteWorkflowStation = z.infer<typeof siteWorkflowStationSchema>;

export const siteWorkflowSchema = z.object({
  changes: z.array(
    z.object({
      startedAt: z.string().nullable().optional(),
      status: siteStatusSchema.optional(),
      stations: z.array(siteWorkflowStationSchema),
      released: siteReleasedSchema,
    }),
  ),
  computedAt: z.string(),
  upToDate: z.boolean(),
});
export type SiteWorkflow = z.infer<typeof siteWorkflowSchema>;

export const siteWorkflowReplySchema = z.object({ data: siteWorkflowSchema });
export const siteStationsReplySchema = z.object({
  data: z.object({ stations: z.array(siteStationSchema) }),
});
