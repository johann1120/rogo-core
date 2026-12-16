import { z } from 'zod';

export const siteAreaSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  order: z.number().int(),
  archived: z.boolean(),
  version: z.number().int(),
  canAdd: z.boolean().optional(),
});
export type SiteArea = z.infer<typeof siteAreaSchema>;

export const siteAreasReplySchema = z.object({
  data: z.array(siteAreaSchema),
  canAddRoot: z.boolean().optional(),
});
