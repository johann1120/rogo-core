import { z } from 'zod';

// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.4):
// `GET /api/change-requests/:id/park-suggestion`. A decision model's answer to "what clears this
// park", shown, never followed. `none` whenever there is nothing to show — the change request is
// not blocked, its park has no answer (none asked, still being answered, abstained), or the answer
// is an older park's.

// The step a redo option names, as the page words it: an activity by its name, a review gate by
// its label (its producer when it has none), the phases step as the implementation.
export const parkSuggestionStepSchema = z.object({
  kind: z.enum(['activity', 'gate', 'phases']),
  // The activity; a gate's producer; null for the phases step.
  activityType: z.string().nullable(),
  // A gate's label; null otherwise, or when it has none.
  label: z.string().nullable(),
});
export type ParkSuggestionStep = z.infer<typeof parkSuggestionStepSchema>;

export const parkSuggestionOptionSchema = z.object({
  // The option's key as asked: `resume`, `override`, `ask_requester`, `unknown`, `redo:<n>`.
  key: z.string(),
  action: z.enum(['resume', 'redo', 'override', 'ask_requester', 'unknown']),
  // A redo's step, at the park's level (the park's phase, or null at the change request's).
  stepIndex: z.number().int().nullable(),
  phaseId: z.string().nullable(),
  step: parkSuggestionStepSchema.nullable(),
  probability: z.number().min(0).max(1),
});
export type ParkSuggestionOption = z.infer<typeof parkSuggestionOptionSchema>;

export const parkSuggestionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('none') }),
  z.object({
    status: z.literal('ready'),
    decisionId: z.string(),
    // The park it answers: its `cr.blocked` event id.
    parkEventId: z.string(),
    // The answering model, `<provider>/<served name>`, and its version as it named itself.
    model: z.string(),
    modelVersion: z.string().nullable(),
    // The top option's probability against the purpose's bands: only `high` is shown.
    band: z.enum(['low', 'review', 'high']),
    // Most probable first, at most three.
    options: z.array(parkSuggestionOptionSchema),
  }),
]);
export type ParkSuggestion = z.infer<typeof parkSuggestionSchema>;

export const parkSuggestionResponseSchema = z.object({ data: parkSuggestionSchema });
