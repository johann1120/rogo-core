import { z } from 'zod';

import { wireSchema } from '../shared/wire.js';

// Model uses (_plans/jev/jev-pilots-implementation.md 2.11): a named place in Rogo that calls a
// model directly, not through an agent, with the entry it calls and its fallbacks, chosen on the
// Model uses admin page. The uses are the api's catalog; the page restates none of them.

// Whether an entry can answer from this box: its provider's URL and key here, or disabled.
export const modelUseRouteStateSchema = z.enum(['ready', 'no_url', 'no_key', 'disabled']);
export type ModelUseRouteState = z.infer<typeof modelUseRouteStateSchema>;

export const modelUseEntrySchema = z.object({
  id: z.string(),
  // `<provider>/<served name>`.
  model: z.string(),
  label: z.string(),
  providerId: z.string(),
  wire: wireSchema,
  state: modelUseRouteStateSchema,
});
export type ModelUseEntry = z.infer<typeof modelUseEntrySchema>;

// What a decide purpose may do with an answer, read-only on the page: its declared mode,
// whether ROGO_DECIDE_ACT lists it, and the models it has a fitted threshold for — so a model
// change shows that the new model has none.
export const modelUseDecideSchema = z.object({
  mode: z.enum(['off', 'shadow', 'advise']),
  actListed: z.boolean(),
  thresholdModels: z.array(z.string()),
});
export type ModelUseDecide = z.infer<typeof modelUseDecideSchema>;

export const modelUseSchema = z.object({
  id: z.string(),
  consumer: z.string(),
  consumerLabel: z.string(),
  label: z.string(),
  description: z.string(),
  // The wires its adapter speaks.
  accepts: z.array(wireSchema),
  // Ask's declared execution selection; clients do not infer this from available wires.
  askPolicy: z
    .object({
      selection: z.enum(['configured', 'assigned']),
      evidenceTools: z.boolean(),
      supportPolicy: z
        .object({
          id: z.string(),
          maxTurns: z.number().int().positive(),
          unit: z.enum(['model_turns', 'tool_calls']).nullable(),
          timeoutMs: z.number().int().positive(),
          contextTokens: z.number().int().positive(),
          knownCapacity: z.boolean(),
        })
        .optional(),
      refusal: z.string().optional(),
    })
    .optional(),
  // The entry it calls first, as stored (a disabled one included, said so); null: none.
  entry: modelUseEntrySchema.nullable(),
  fallbacks: z.array(modelUseEntrySchema),
  // What it may be set to: the enabled entries, on enabled providers, of a wire it accepts.
  candidates: z.array(modelUseEntrySchema),
  decide: modelUseDecideSchema.nullable(),
  // Who chose it and when; null when nothing was ever set.
  inactiveReason: z.string().optional(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type ModelUse = z.infer<typeof modelUseSchema>;

export const modelUsesResponseSchema = z.object({ data: z.array(modelUseSchema) });

export const putModelUseBodySchema = z
  .object({
    entryId: z.string().min(1).nullable(),
    fallbackEntryIds: z.array(z.string().min(1)),
  })
  .strict();
export type PutModelUseBody = z.infer<typeof putModelUseBodySchema>;

export const modelUseParamsSchema = z.object({ useId: z.string().min(1).max(100) });
