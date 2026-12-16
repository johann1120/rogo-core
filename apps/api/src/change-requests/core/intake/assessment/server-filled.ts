// What Rogo fills in a submitted assessment, and the shape the analyst is
// asked for without it (pipeline-efficiency #1d).
//
// An acceptance criterion's id is positional — `R3-AC2` is "R3's second
// criterion" — and nothing downstream keys on it: the documents and the review
// surface print it, no gate or later step looks one up. Asking the model for
// it bought nothing and cost refusals: CR-3 sent `R1-1, R1-2`, CR-2 `r1-1`, and
// each was a full regeneration of the assessment. So the server numbers them,
// by position, on both submit paths (the contract's `normalise`, the live
// session's handler), and the model is shown a criterion with no `id` at all.
//
// The STORED shape is unchanged — `acceptanceCriterionSchema.id` stays
// required — so every reader of a stored assessment sees the ids it always did.

import { submitAssessmentSchema } from '@rogo/api-schemas';
import { z } from 'zod';

// The numbering lives with every intake's (model-step-tools 2.2): `../acceptance-criteria.ts`.
import { advertisedRequirementSchema } from '../acceptance-criteria.js';

// ── the advertised shape ────────────────────────────────────────────────────

// `submitAssessmentSchema` minus the criterion ids — what the prompt's output
// schema shows and what both submit tools advertise.
export const advertisedAssessmentSchema = z.object({
  ...submitAssessmentSchema.shape,
  requirements: z.array(advertisedRequirementSchema).min(1),
});
