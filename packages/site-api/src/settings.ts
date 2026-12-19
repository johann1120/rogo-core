import { z } from 'zod';

export const workListSettingsSchema = z.object({
  areaIds: z.array(z.string()).max(500),
  grouping: z.enum(['area', 'status', 'kind', 'askedBy', 'none']).optional(),
  groupBy: z.enum(['area', 'none']),
  status: z.enum(['label', 'line']),
  owner: z.enum(['mine', 'everyone']),
  density: z.enum(['comfortable', 'condensed']).optional(),
  show: z
    .array(z.enum(['not_started', 'in_flight', 'done']))
    .max(3)
    .optional(),
});
export type WorkListSettings = z.infer<typeof workListSettingsSchema>;

export const WORK_LIST_DEFAULTS: WorkListSettings = {
  areaIds: [],
  groupBy: 'area',
  status: 'label',
  owner: 'everyone',
};

export const workListSettingsReplySchema = z.object({ data: workListSettingsSchema });

export const SITE_PANEL_WIDTH_MIN = 160;
export const SITE_PANEL_WIDTH_MAX = 960;

export const sitePanelSchema = z.object({
  open: z.boolean(),
  width: z.number().int().min(SITE_PANEL_WIDTH_MIN).max(SITE_PANEL_WIDTH_MAX),
});
export type SitePanel = z.infer<typeof sitePanelSchema>;

export const siteConversationPlacementSchema = z.enum(['panels', 'bar', 'full']);
export type SiteConversationPlacement = z.infer<typeof siteConversationPlacementSchema>;

const windowSide = z.number().int().min(200).max(10_000);
const windowEdge = z.number().int().min(-10_000).max(10_000);

export const siteConversationWindowSchema = z.object({
  width: windowSide,
  height: windowSide,
  left: windowEdge,
  top: windowEdge,
});
export type SiteConversationWindow = z.infer<typeof siteConversationWindowSchema>;

export const siteReplyLengthSchema = z.enum(['short', 'normal', 'detailed']);
export type SiteReplyLength = z.infer<typeof siteReplyLengthSchema>;

export const siteConversationSettingsSchema = z.object({
  placement: siteConversationPlacementSchema,
  panels: z.object({ nav: sitePanelSchema, dock: sitePanelSchema }),
  window: siteConversationWindowSchema.optional(),
  replyLength: siteReplyLengthSchema.optional(),
});
export type SiteConversationSettings = z.infer<typeof siteConversationSettingsSchema>;

export const SITE_CONVERSATION_DEFAULTS: SiteConversationSettings = {
  placement: 'panels',
  panels: { nav: { open: true, width: 260 }, dock: { open: true, width: 400 } },
};

export const siteConversationSettingsReplySchema = z.object({
  data: siteConversationSettingsSchema,
});

export const sitePlaceQuerySchema = z.object({ project: z.string().optional() });
export type SitePlaceQuery = z.infer<typeof sitePlaceQuerySchema>;
