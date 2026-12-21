import { z } from 'zod';
import { knownOnly } from './known.js';
import { sitePlaceQuerySchema } from './settings.js';

export const SITE_EVENT_CURSOR_MAX = 80;

export const siteEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('request.created'), id: z.string() }),
  z.object({ type: z.literal('request.changed'), id: z.string() }),
  z.object({ type: z.literal('areas.changed') }),
  z.object({ type: z.literal('work_proposal.created'), id: z.string() }),
  z.object({ type: z.literal('work_proposal.changed'), id: z.string() }),
  z.object({
    type: z.literal('conversation.event'),
    id: z.string(),
    seq: z.number().int().positive(),
  }),
]);
export type SiteEvent = z.infer<typeof siteEventSchema>;

export const siteEventsQuerySchema = sitePlaceQuerySchema.extend({
  after: z.string().min(1).max(SITE_EVENT_CURSOR_MAX).optional(),
  wait: z.literal('0').optional(),
});

export type SiteEventsQuery = z.infer<typeof siteEventsQuerySchema>;

export const siteEventsSchema = z.object({
  events: knownOnly(siteEventSchema),
  cursor: z.string(),
  reread: z.boolean(),
});
export type SiteEvents = z.infer<typeof siteEventsSchema>;

export const siteEventsReplySchema = z.object({ data: siteEventsSchema });

export const siteStreamFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), event: siteEventSchema, cursor: z.string() }),
  z.object({ kind: z.literal('reread'), cursor: z.string() }),
  z.object({ kind: z.literal('heartbeat'), cursor: z.string() }),
]);
export type SiteStreamFrame = z.infer<typeof siteStreamFrameSchema>;

export const SITE_STREAM_CONTENT_TYPE = 'text/event-stream';

export function siteStreamLine(frame: SiteStreamFrame): string {
  return `data: ${JSON.stringify(frame)}\n\n`;
}
