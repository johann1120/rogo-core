import { z } from 'zod';

export const siteRoleSchema = z.enum(['viewer', 'requester', 'product_owner']);
export type SiteRole = z.infer<typeof siteRoleSchema>;

export const siteSwitchesSchema = z.object({
  canCreate: z.boolean(),
  canAddNotes: z.boolean(),
  canAddFiles: z.boolean(),
  canAnswerQuestions: z.boolean(),
  canTalkToAgent: z.boolean(),
  canManageAreas: z.boolean(),
  canOrderWork: z.boolean(),
  canControlWork: z.boolean().optional(),
});
export type SiteSwitches = z.infer<typeof siteSwitchesSchema>;

export const siteProjectPlaceSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  role: siteRoleSchema,
  can: siteSwitchesSchema,
});

export const siteProductPlaceSchema = z.object({
  productId: z.string(),
  name: z.string(),
  role: siteRoleSchema.nullable(),
  can: siteSwitchesSchema,
  projects: z.array(siteProjectPlaceSchema),
});
export type SiteProductPlace = z.infer<typeof siteProductPlaceSchema>;

export const siteLastPlaceSchema = z.object({
  productId: z.string(),
  projectId: z.string().nullable(),
});
export type SiteLastPlace = z.infer<typeof siteLastPlaceSchema>;

export const meSchema = z.object({
  person: z.object({ id: z.string(), name: z.string() }),
  site: z.object({ name: z.string(), link: z.string() }),
  places: z.array(siteProductPlaceSchema),
  otherSites: z.array(z.object({ name: z.string(), link: z.string() })),
  lastPlace: siteLastPlaceSchema.nullable(),
});
export type Me = z.infer<typeof meSchema>;

export const meReplySchema = z.object({ data: meSchema });
