import { z } from 'zod';

// One functional area across repositories (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 10): a capability of a customer groups functional areas, one or more per repository. Overlaps
// and the functional area question treat its members as one; a work item still targets
// functional areas, never a capability.

export const capabilityMemberSchema = z.object({
  repositoryId: z.uuid(),
  functionalAreaId: z.string().min(1).max(64),
});
export type CapabilityMember = z.infer<typeof capabilityMemberSchema>;

export const capabilitySchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  name: z.string(),
  purpose: z.string().nullable(),
  members: z.array(
    capabilityMemberSchema.extend({
      repositoryName: z.string(),
      // Its name in today's code map; null when it is no longer there ("not in the code map"),
      // kept so a rename is fixed by a person rather than lost.
      functionalAreaName: z.string().nullable(),
    }),
  ),
  createdBy: z.string().nullable(),
  updatedAt: z.string(),
});
export type Capability = z.infer<typeof capabilitySchema>;

// A functional area id present in two or more of the customer's repositories, in no capability.
export const capabilitySuggestionSchema = z.object({
  functionalAreaId: z.string(),
  name: z.string(),
  members: z.array(capabilityMemberSchema.extend({ repositoryName: z.string() })),
});
export type CapabilitySuggestion = z.infer<typeof capabilitySuggestionSchema>;

export const capabilitiesResponseSchema = z.object({
  data: z.object({
    capabilities: z.array(capabilitySchema),
    suggestions: z.array(capabilitySuggestionSchema),
  }),
});

export const capabilitiesQuerySchema = z.object({ customerId: z.uuid() });

// `POST /api/capabilities` and `PUT /api/capabilities/:id`: the whole capability.
export const capabilityBodySchema = z.object({
  customerId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  purpose: z.string().trim().max(600).nullable().default(null),
  members: z.array(capabilityMemberSchema).min(1).max(100),
});
export type CapabilityBody = z.infer<typeof capabilityBodySchema>;
