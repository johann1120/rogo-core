import { z } from 'zod';

export const SITE_REVIEW_INTAKE_STATES = [
  'reading',
  'questions',
  'drafting',
  'revising',
  'submitted',
  'approving',
  'approved',
  'closed',
  'failed',
] as const;
export const siteReviewIntakeStateSchema = z.enum(SITE_REVIEW_INTAKE_STATES);
export type SiteReviewIntakeState = z.infer<typeof siteReviewIntakeStateSchema>;

export const siteReviewVersionSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(['draft', 'submitted']),
});
export type SiteReviewVersion = z.infer<typeof siteReviewVersionSchema>;

export const siteReviewVerdictSchema = z.object({
  outcome: z.enum(['proceed', 'needs_epic', 'duplicate_of', 'reject', 'defer']),
  reason: z.array(z.string()),
  duplicateOf: z.string().optional(),
});
export type SiteReviewVerdict = z.infer<typeof siteReviewVerdictSchema>;

export const siteReviewRequirementSchema = z.object({
  id: z.string(),
  title: z.string(),
  statement: z.array(z.string()),
  acceptanceCriteria: z.array(z.object({ id: z.string(), criterion: z.string() })),
  from: z.string().optional(),
});
export type SiteReviewRequirement = z.infer<typeof siteReviewRequirementSchema>;

export const siteReviewComponentSchema = z.object({
  key: z.string(),
  label: z.string(),
  primary: z.boolean(),
});
export type SiteReviewComponent = z.infer<typeof siteReviewComponentSchema>;

export const siteReviewChangeRequestSchema = z.object({
  key: z.string(),
  project: z.string().nullable(),
  title: z.string().nullable(),
  requirements: z.array(siteReviewRequirementSchema),
  scope: z.object({ in: z.array(z.string()), out: z.array(z.string()) }),
  components: z.array(siteReviewComponentSchema),
  constraints: z.array(z.object({ constraint: z.string(), why: z.array(z.string()) })),
});
export type SiteReviewChangeRequest = z.infer<typeof siteReviewChangeRequestSchema>;

export const siteReviewDecisionSchema = z.object({
  decision: z.string(),
  chosen: z.string(),
  reason: z.string(),
  source: z.enum(['you', 'code', 'assumed', 'carried']),
});
export type SiteReviewDecision = z.infer<typeof siteReviewDecisionSchema>;

export const siteReviewChangeSchema = z.object({
  by: z.enum(['analyst', 'answer', 'comment', 'needs', 'delivery']),
  question: z.string().optional(),
});
export type SiteReviewChange = z.infer<typeof siteReviewChangeSchema>;

export const siteReviewPlanSchema = z.object({
  goals: z.array(z.string()),
  nonGoals: z.array(z.string()),
  risks: z.array(z.object({ risk: z.string(), mitigation: z.string() })),
  waves: z.array(z.array(z.string())),
});
export type SiteReviewPlan = z.infer<typeof siteReviewPlanSchema>;

export const siteIntakeReviewSchema = z.object({
  member: z.object({ id: z.string(), title: z.string(), number: z.string().nullable() }),
  stage: z.object({ steps: z.array(z.string()), current: z.number().int().min(0) }),
  intake: z.object({ state: siteReviewIntakeStateSchema }),
  version: siteReviewVersionSchema.nullable(),
  verdict: siteReviewVerdictSchema.nullable(),
  understood: z.array(z.string()),
  changeRequests: z.array(siteReviewChangeRequestSchema),
  decisions: z.array(siteReviewDecisionSchema),
  changes: z.record(z.string(), siteReviewChangeSchema),
  plan: siteReviewPlanSchema.optional(),
});
export type SiteIntakeReview = z.infer<typeof siteIntakeReviewSchema>;

export const siteIntakeReviewsSchema = z.object({ reviews: z.array(siteIntakeReviewSchema) });
export type SiteIntakeReviews = z.infer<typeof siteIntakeReviewsSchema>;

export const siteIntakeReviewReplySchema = z.object({ data: siteIntakeReviewsSchema });
