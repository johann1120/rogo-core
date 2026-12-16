// The change of an amended plan step (_plans/plan-amend-step.md): one person-approved change to one
// step of the accepted plan (`doc.amendments`). `changes.ts` lists it in the closed `CrChange`
// union; `apply-plan-amendments.ts` holds its rule. Written and read only by the owner of the
// amended plan (`core/pipeline/plan-amendments/`).
//
//   planStepAmended  a step amended, once per amendment id: a second of the same id is refused

import { crViewPlanAmendmentSchema } from '@rogo/api-schemas';
import { z } from 'zod';

const planStepAmended = z.strictObject({
  kind: z.literal('planStepAmended'),
  amendment: crViewPlanAmendmentSchema,
});

// Spread at the end of `crChangeSchema`'s variants.
export const PLAN_AMENDMENT_CHANGES = [planStepAmended] as const;

export type PlanAmendmentChange = z.infer<(typeof PLAN_AMENDMENT_CHANGES)[number]>;
