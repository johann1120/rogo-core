import { z } from 'zod';
import { siteOpIdSchema } from './op-id.js';

export const SITE_CONTROLS = ['start', 'hold', 'resume', 'cancel', 'release'] as const;
export const SITE_REQUEST_ACTS = [...SITE_CONTROLS, 'close'] as const;
export type SiteControlName = (typeof SITE_REQUEST_ACTS)[number];

export const siteControlSchema = z.discriminatedUnion('offered', [
  z.object({ offered: z.literal(true) }),
  z.object({ offered: z.literal(false), reason: z.string() }),
]);
export type SiteControl = z.infer<typeof siteControlSchema>;

export const siteHoldSchema = z.object({ by: z.string(), at: z.string() });
export type SiteHold = z.infer<typeof siteHoldSchema>;

export const siteRequestControlsSchema = z.object({
  version: z.string(),
  start: siteControlSchema,
  hold: siteControlSchema,
  resume: siteControlSchema,
  cancel: siteControlSchema,
  release: siteControlSchema,
  close: siteControlSchema.optional(),
  held: siteHoldSchema.nullable(),
  preview: z.string().nullable(),
});
export type SiteRequestControls = z.infer<typeof siteRequestControlsSchema>;

export const siteControlBodySchema = z.object({
  opId: siteOpIdSchema,
  version: z.string().min(1).max(128),
});
export type SiteControlBody = z.infer<typeof siteControlBodySchema>;

export const siteControlResultSchema = z.object({
  act: z.enum(SITE_CONTROLS),
  done: z.array(z.string()),
  controls: siteRequestControlsSchema,
});
export const siteCloseResultSchema = siteControlResultSchema.extend({ act: z.literal('close') });
export type SiteControlResult =
  | z.infer<typeof siteControlResultSchema>
  | z.infer<typeof siteCloseResultSchema>;
export const siteControlReplySchema = z.object({ data: siteControlResultSchema });
export const siteCloseReplySchema = z.object({ data: siteCloseResultSchema });

export const SITE_WORK_MODES = ['accept', 'start', 'release'] as const;
export const siteWorkModeNameSchema = z.enum(SITE_WORK_MODES);
export type SiteWorkModeName = z.infer<typeof siteWorkModeNameSchema>;
export const siteWorkModeSchema = z.enum(['manual', 'auto']);
export type SiteWorkMode = z.infer<typeof siteWorkModeSchema>;

export const siteWorkPolicySchema = z.object({
  version: z.number().int().min(0),
  accept: siteWorkModeSchema,
  start: siteWorkModeSchema,
  release: siteWorkModeSchema,
  paused: z.array(siteWorkModeNameSchema),
});
export type SiteWorkPolicy = z.infer<typeof siteWorkPolicySchema>;
export const siteWorkPolicyReplySchema = z.object({ data: siteWorkPolicySchema });

export const siteWorkPolicyBodySchema = z.object({
  opId: siteOpIdSchema,
  version: z.number().int().min(0),
  accept: siteWorkModeSchema,
  start: siteWorkModeSchema,
  release: siteWorkModeSchema,
});
export type SiteWorkPolicyBody = z.infer<typeof siteWorkPolicyBodySchema>;
