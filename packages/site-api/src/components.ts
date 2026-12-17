import { z } from 'zod';

export const siteRequestComponentSchema = z.object({
  projectId: z.string(),
  key: z.string(),
});
export type SiteRequestComponent = z.infer<typeof siteRequestComponentSchema>;

export const siteComponentSchema = z.object({
  key: z.string(),
  label: z.string(),
});
export type SiteComponent = z.infer<typeof siteComponentSchema>;

export const siteProjectComponentsSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  components: z.array(siteComponentSchema),
});
export type SiteProjectComponents = z.infer<typeof siteProjectComponentsSchema>;

export const siteComponentsReplySchema = z.object({
  data: z.object({ projects: z.array(siteProjectComponentsSchema) }),
});
export type SiteComponentsReply = z.infer<typeof siteComponentsReplySchema>;
