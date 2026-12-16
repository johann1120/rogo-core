import { z } from 'zod';

import {
  workItemFunctionalAreaSchema,
  workItemKindSchema,
  workItemStatusSchema,
} from './work-item.js';

// The model's aids in the work item form
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b). The model
// aids; it never drives: each suggestion comes with its reason, and a person
// takes it or leaves it. Nothing here is saved.

// The form's draft as far as it has got: every field but the scope may still
// be empty.
export const aidDraftSchema = z.object({
  clientId: z.uuid(),
  customerId: z.uuid(),
  // The work item being edited, left out of its own suggestions; absent on a
  // new one.
  id: z.uuid().optional(),
  kind: workItemKindSchema,
  title: z.string().max(255).default(''),
  description: z.string().max(20_000).default(''),
  projectIds: z.array(z.uuid()).default([]),
  functionalAreas: z.array(workItemFunctionalAreaSchema).default([]),
});
export type AidDraft = z.infer<typeof aidDraftSchema>;

// `POST /api/work-items/aids/similar-work` — "Already in the list?"
export const similarWorkSuggestionSchema = z.object({
  workItem: z.object({
    id: z.uuid(),
    kind: workItemKindSchema,
    displayNumber: z.string(),
    title: z.string(),
    status: workItemStatusSchema,
  }),
  reason: z.string(),
});
export type SimilarWorkSuggestion = z.infer<typeof similarWorkSuggestionSchema>;

// `POST /api/work-items/aids/suggest-functional-areas` — "Suggested", the primary first.
export const suggestedFunctionalAreaSchema = workItemFunctionalAreaSchema.extend({
  reason: z.string(),
});
export type SuggestedFunctionalArea = z.infer<typeof suggestedFunctionalAreaSchema>;

export const similarWorkResponseSchema = z.object({
  suggestions: z.array(similarWorkSuggestionSchema),
});
export const suggestedFunctionalAreasResponseSchema = z.object({
  suggestions: z.array(suggestedFunctionalAreaSchema),
});
