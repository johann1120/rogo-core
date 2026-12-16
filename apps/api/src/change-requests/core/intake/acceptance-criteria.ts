// An acceptance criterion's id, filled by Rogo for every intake (model-step-tools 2.2): moved here
// from the request intake's assessment (`assessment/server-filled.ts`, pipeline-efficiency #1d) so
// the change request intake numbers its proposals' criteria the same way.
//
// An acceptance criterion's id is positional — `R3-AC2` is "R3's second criterion" — and nothing
// downstream keys on it. Asking the model for it bought nothing and cost refusals: CR-3 sent
// `R1-1, R1-2`, and the change request intake's models wrote `AC1, AC2…` (22 `ac_prefix` findings
// in 4 of 5 sessions). So the server numbers them, by position, and the model is shown a criterion
// with no `id` at all. The STORED shape is unchanged — `acceptanceCriterionSchema.id` stays required.

import { acceptanceCriterionSchema, assessmentRequirementSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

// `R3` + its second criterion → `R3-AC2`. The form the stored schema's comment
// and every document already use.
export function acceptanceCriterionId(requirementId: string, position: number): string {
  return `${requirementId}-AC${String(position + 1)}`;
}

// Numbers every acceptance criterion by its position under its requirement,
// replacing whatever id the model sent (a model that still sends one is
// renumbered, never refused). Only where the shape is the one the schema
// expects — a requirement object with a string `id` and an array of criterion
// objects; anything else is left for the schema to refuse. Pure: the input is
// never mutated.
export function numberAcceptanceCriteria(raw: Record<string, unknown>): Record<string, unknown> {
  const requirements = raw['requirements'];
  if (!Array.isArray(requirements)) return raw;
  return { ...raw, requirements: requirements.map((requirement) => numbered(requirement)) };
}

function numbered(requirement: unknown): unknown {
  if (!isRecord(requirement)) return requirement;
  const id = requirement['id'];
  const criteria: unknown = requirement['acceptanceCriteria'];
  if (typeof id !== 'string' || !Array.isArray(criteria)) return requirement;
  return {
    ...requirement,
    acceptanceCriteria: (criteria as unknown[]).map((criterion, position) =>
      isRecord(criterion) ? { ...criterion, id: acceptanceCriterionId(id, position) } : criterion,
    ),
  };
}

// ── the advertised shape ────────────────────────────────────────────────────

const advertisedCriteria = z
  .array(acceptanceCriterionSchema.omit({ id: true }))
  .min(1)
  .describe(
    'Each criterion with its shape. Rogo numbers them by position (R3-AC1, R3-AC2, …) — ' +
      'send no id.',
  );

// A requirement as the model is asked for it: its criteria without ids. Rebuilt from the shape
// rather than `.extend`ed: the requirement schema's nfrCategory refinements are not expressible in a
// JSON schema, and the advertised shape enforces nothing anyway — the strict schema judges.
export const advertisedRequirementSchema = z.object({
  ...assessmentRequirementSchema.shape,
  acceptanceCriteria: advertisedCriteria,
});
