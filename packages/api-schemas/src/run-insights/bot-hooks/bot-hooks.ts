// A System's hooks (_plans/cr-retro/improvement-bot.md, 2.5): a person hooks a System to some event
// types; each event of its customer is posted to the URL, signed with the hook's secret
// (`X-Rogo-Signature: sha256=<HMAC-SHA256(secret, raw body)>`). The operations System's hook has no
// customer and receives every customer's events of its types
// (_plans/change-request-agent-interface.md, 5.5). People's routes only, under
// `/api/systems/:id/hooks`; the secret is returned once, when the hook is made.

import { z } from 'zod';

// The events a bot may hook (core/bot-hooks/domain.ts holds the same list).
export const hookedEventTypeSchema = z.enum([
  'cr.run_record.sealed',
  'cr.run_audit.audited',
  'cr.retrospective.finished',
  'cr.retrospective.answered',
  'cr.finding.decided',
  'run_analysis.answered',
  // A change request's signal (_plans/change-request-agent-interface.md, 5.4); its data is
  // `crSignalDataSchema`.
  'cr.signal.needs_you',
  'cr.signal.stuck',
  'cr.signal.failed',
  'cr.signal.stranded',
  'cr.signal.ready',
  'cr.signal.ended',
  'cr.signal.finished',
  // A work item's signal (_plans/work-tracking-agent-interface.md, 4.5); its data is
  // `workSignalDataSchema`.
  'work.signal.ready_to_close',
  'work.signal.plan_moved',
  'work.signal.stale',
  'work.signal.proposal_decided',
  'work.signal.proposal_created',
]);
export type HookedEventType = z.infer<typeof hookedEventTypeSchema>;

export const botHookParamSchema = z.object({ id: z.uuid(), hookId: z.uuid() });
export const botHooksSystemParamSchema = z.object({ id: z.uuid() });

const hookUrlSchema = z
  .string({ error: 'Give the URL the bot listens on.' })
  .trim()
  .max(2000)
  .refine((raw) => {
    try {
      const { protocol } = new URL(raw);
      return protocol === 'https:' || protocol === 'http:';
    } catch {
      return false;
    }
  }, 'An http or https URL.');

const hookEventsSchema = z
  .array(hookedEventTypeSchema)
  .min(1, 'Pick at least one event.')
  .max(hookedEventTypeSchema.options.length);

export const botHookCreateBodySchema = z.object({ url: hookUrlSchema, events: hookEventsSchema });
export type BotHookCreateBody = z.infer<typeof botHookCreateBodySchema>;

// What is sent changes, the rest stays.
export const botHookUpdateBodySchema = z
  .object({
    url: hookUrlSchema.optional(),
    events: hookEventsSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), 'Nothing to change.');
export type BotHookUpdateBody = z.infer<typeof botHookUpdateBodySchema>;

// Re-send the customer's events since a time — those from before the hook was made too — each as a
// new delivery. At most 100 a call.
export const botHookRedeliverBodySchema = z.object({
  since: z.iso.datetime(),
  eventTypes: z.array(hookedEventTypeSchema).min(1).optional(),
  changeRequestId: z.uuid().optional(),
});
export type BotHookRedeliverBody = z.infer<typeof botHookRedeliverBodySchema>;

export const botHookDeliveryWireSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  eventId: z.string(),
  redelivery: z.number().int(),
  changeRequestId: z.string().nullable(),
  attempts: z.number().int(),
  nextAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  givenUpAt: z.string().nullable(),
  lastAttemptAt: z.string().nullable(),
  lastStatus: z.number().int().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
});
export type BotHookDeliveryWire = z.infer<typeof botHookDeliveryWireSchema>;

export const botHookWireSchema = z.object({
  id: z.uuid(),
  systemId: z.uuid(),
  // Null for the operations System's hook: every customer's events.
  customerId: z.uuid().nullable(),
  url: z.string(),
  events: z.array(hookedEventTypeSchema),
  active: z.boolean(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  // Its latest deliveries, newest first.
  recent: z.array(botHookDeliveryWireSchema),
});
export type BotHookWire = z.infer<typeof botHookWireSchema>;

export const botHookCreatedWireSchema = z.object({
  hook: botHookWireSchema,
  // Shown this once: the bot verifies every delivery with it.
  secret: z.string(),
});
export type BotHookCreatedWire = z.infer<typeof botHookCreatedWireSchema>;

export const botHookRedeliveredWireSchema = z.object({
  queued: z.number().int(),
  // There were more than a call re-sends: ask again from a later `since`.
  truncated: z.boolean(),
});
export type BotHookRedeliveredWire = z.infer<typeof botHookRedeliveredWireSchema>;
