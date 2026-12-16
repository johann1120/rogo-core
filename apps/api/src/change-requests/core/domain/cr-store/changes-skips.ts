// The changes of a skipped plan step (_plans/agent-cr-wait-note-and-step-handoff.md 3.2): a step
// of the accepted plan the phase no longer owes (`doc.skips`). `changes.ts` lists them in the
// closed `CrChange` union; `apply-skips.ts` holds their rules. Written only by the owner of "the
// steps this phase owes" (`core/pipeline/owed-steps/`), which is also their one reader.
//
//   stepSkipped        a step skipped, once per (plan phase, step): a second is refused
//   stepSkipWithdrawn  the skip taken back; refused when there is none

import { crViewStepSkipSchema } from '@rogo/api-schemas';
import { z } from 'zod';

const stepSkipped = z.strictObject({
  kind: z.literal('stepSkipped'),
  skip: crViewStepSkipSchema,
});
const stepSkipWithdrawn = z.strictObject({
  kind: z.literal('stepSkipWithdrawn'),
  planPhaseId: z.string().min(1),
  stepId: z.string().min(1),
});

// Spread at the end of `crChangeSchema`'s variants.
export const SKIP_CHANGES = [stepSkipped, stepSkipWithdrawn] as const;

export type SkipChange = z.infer<(typeof SKIP_CHANGES)[number]>;
