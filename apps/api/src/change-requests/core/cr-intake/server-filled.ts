// What Rogo fills in a change request intake's proposal, and the shape the analyst is asked for
// without it (model-step-tools 2.2):
//
//   - each proposed change request's acceptance criteria numbered `R<n>-AC<k>` by position
//     (`numberAcceptanceCriteria`, the request intake's own rule, `intake/acceptance-criteria.ts`):
//     the evidence's 22 `ac_prefix` findings in 4 of 5 sessions were models writing `AC1…`;
//   - `notes` advertised as the intake's kind's own schema (`intakeStrategy(kind, purpose)
//     .notesSchema`), not a free record: a Bug's `notes.cause` sent as a string was refused twice.
//
// The stored proposal (`proposalSchema`) is unchanged; the gate judges the numbered payload.

import { proposalDraftSchema, proposalSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  advertisedRequirementSchema,
  numberAcceptanceCriteria,
} from '../intake/acceptance-criteria.js';
import type { FeatureToolsInput } from '../structured-contract/contract.js';
import type { IntakeKindName } from './kinds/kind-name.js';
import { intakeStrategy } from './kinds/registry.js';

// The step parameters the run tells the tools which kind and purpose it shapes, so the submit and
// draft tools advertise that kind's `notes` (set by the intake's run, never by a caller).
export const INTAKE_KIND_PARAMETER = 'intakeKind';
export const INTAKE_PURPOSE_PARAMETER = 'intakePurpose';

const KIND_NAMES: readonly IntakeKindName[] = ['request', 'bug', 'tech_debt', 'epic'];

/** Every proposed change request's criteria numbered by position, as on the request intake. */
export function numberProposalCriteria(raw: Record<string, unknown>): Record<string, unknown> {
  const own = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'needs'));
  const changeRequests = own['changeRequests'];
  if (!Array.isArray(changeRequests)) return own;
  return {
    ...own,
    changeRequests: changeRequests.map((entry: unknown) =>
      isRecord(entry) ? numberAcceptanceCriteria(entry) : entry,
    ),
  };
}

// The `notes` the run's kind takes; a free record when the run did not say (a spec's tools).
export function notesSchemaOf(input: Pick<FeatureToolsInput, 'stepParameters'>): z.ZodType {
  const told = new Map<string, unknown>(Object.entries(input.stepParameters));
  const kind = told.get(INTAKE_KIND_PARAMETER);
  const purpose = told.get(INTAKE_PURPOSE_PARAMETER);
  if (typeof kind !== 'string' || !(KIND_NAMES as readonly string[]).includes(kind))
    return proposalSchema.shape.notes;
  return intakeStrategy(kind as IntakeKindName, purpose === 'rework' ? 'rework' : 'shape')
    .notesSchema;
}

const advertisedChangeRequest = z.object({
  ...proposalSchema.shape.changeRequests.element.shape,
  requirements: z.array(advertisedRequirementSchema).min(1),
});

/** `submit_proposal`'s shape as the model is asked for it: no criterion ids, the kind's notes. */
export function advertisedProposalSchema(notes: z.ZodType = proposalSchema.shape.notes) {
  return z.object({
    ...proposalSchema.omit({ needs: true }).shape,
    changeRequests: z.array(advertisedChangeRequest).max(8),
    notes,
  });
}

/** `update_proposal`'s shape: every field optional, as before, with the same two changes. */
export function advertisedProposalDraftSchema(notes: z.ZodType = proposalSchema.shape.notes) {
  return z.object({
    ...proposalDraftSchema.omit({ needs: true }).shape,
    changeRequests: z
      .array(
        advertisedChangeRequest
          .partial()
          .extend({ key: proposalSchema.shape.changeRequests.element.shape.key }),
      )
      .max(8)
      .optional(),
    notes: notes.optional(),
  });
}
