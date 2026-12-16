import { z } from 'zod';

// Captured when the stop is selected, never reconstructed from current settings.
export const stopPointSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('repository_policy'),
    repositoryId: z.string().min(1),
    setting: z.enum(['dispatcher.stopAfter', 'dispatcher.decision']),
    selectedAt: z.iso.datetime(),
  }),
  z.strictObject({
    kind: z.literal('person'),
    by: z.string().min(1),
    selectedAt: z.iso.datetime(),
  }),
  z.strictObject({ kind: z.literal('unknown') }),
]);
export type StopPointSource = z.infer<typeof stopPointSourceSchema>;
export const stopPointExplanationSchema = z.strictObject({
  source: stopPointSourceSchema,
  arrivedAt: z.string().nullable(),
  automation: z.enum(['on', 'off', 'unknown']),
  release: z.enum(['not_arrived', 'released', 'claimed', 'paused', 'pending_checks', 'available']),
  personReleaseOffered: z.boolean(),
  explanation: z.string(),
  next: z.string(),
});
export type StopPointExplanation = z.infer<typeof stopPointExplanationSchema>;
