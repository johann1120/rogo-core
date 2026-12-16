// What Rogo fills in a submitted design triage, and the shape the analyst is
// asked for without it (pipeline-efficiency #9a): the contract's `normalise`
// and `advertisedSchema`, a pair — whatever the first fills, the second leaves
// out.
//
// `rigor` is a transcription, not a judgement. One reading per area the
// assessment classified, each the class the compiled code map declares, and
// `judgedWithoutDeclaredClass` = none of them declares one. Gate G4 already
// demanded exactly that, value for value, yet the model was never handed the
// area map: on CR-3 it grepped six `policy.yaml` files to copy six nulls. Rogo
// holds both inputs in the gate context, so it writes the field itself.
//
// The STORED schema is unchanged: `rigor` is still in `submitDesignTriageSchema`,
// filled here before it parses, so a stored triage, its renderer and its
// routing read exactly as before. G4 stays, as the backstop for this filler and
// the full check on a hand-written `result.json`.

import type { DesignTriageGateContext } from './gate.js';
import { classifiedAreas, compiledRigor } from './gate.js';
import type { SubmitDesignTriageInput } from './schema.js';
import { submitDesignTriageSchema } from './schema.js';

// The readings G4 accepts, from the same two helpers G4 reads: every
// classified area once, in the assessment's order, with its compiled class.
export function filledRigor(
  ctx: Pick<DesignTriageGateContext, 'areaIndex' | 'assessmentAreas'>,
): SubmitDesignTriageInput['rigor'] {
  const compiled = compiledRigor(ctx);
  const readings = classifiedAreas(ctx).map((area) => ({
    area,
    rigor: compiled.get(area) ?? null,
  }));
  return {
    readings,
    judgedWithoutDeclaredClass: readings.every((reading) => reading.rigor === null),
  };
}

// Sets `rigor`, replacing whatever the model sent: it is not advertised, so a
// value that still arrives is a transcription the gate would only have held
// against this one. Pure: the input is never mutated.
export function normaliseDesignTriage(
  raw: Record<string, unknown>,
  ctx: Pick<DesignTriageGateContext, 'areaIndex' | 'assessmentAreas'>,
): Record<string, unknown> {
  return { ...raw, rigor: filledRigor(ctx) };
}

// `submitDesignTriageSchema` minus `rigor` — what the prompt's output schema
// shows and what the submit tool advertises. The whole key goes: Rogo fills
// both of its fields.
export const advertisedDesignTriageSchema = submitDesignTriageSchema.omit({ rigor: true });
