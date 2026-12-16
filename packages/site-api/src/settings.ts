import { z } from 'zod';

export const workListSettingsSchema = z.object({
  areaIds: z.array(z.string()).max(500),
  grouping: z.enum(['area', 'status', 'kind', 'askedBy', 'none']).optional(),
  groupBy: z.enum(['area', 'none']),
  status: z.enum(['label', 'line']),
  owner: z.enum(['mine', 'everyone']),
});
export type WorkListSettings = z.infer<typeof workListSettingsSchema>;

export const WORK_LIST_DEFAULTS: WorkListSettings = {
  areaIds: [],
  groupBy: 'area',
  status: 'label',
  owner: 'everyone',
};

export const workListSettingsReplySchema = z.object({ data: workListSettingsSchema });

export const sitePlaceQuerySchema = z.object({ project: z.string().optional() });
export type SitePlaceQuery = z.infer<typeof sitePlaceQuerySchema>;
