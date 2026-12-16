// What Rogo fills in a submitted planning triage, and the shape the analyst is
// asked for without it (pipeline-efficiency #9b): the contract's `normalise`
// and `advertisedSchema`, a pair — whatever the first fills, the second leaves
// out.
//
//   - `designWasSkipped` — TOLD by the workflow (`stepParameters`, req §12),
//     and already in the gate context. Gate P4 (`design_told`) only ever asked
//     the model to echo it back.
//   - `thinnestSlice.phaseId` — the first phase's id, always. Gate P2
//     (`thinnest_not_first`) refused any other value; the judgement is the
//     ORDER of `phases`, and `thinnestSlice.why` is still the model's.
//
// The STORED schema is unchanged: both fields are still in
// `submitPlanningTriageSchema`, filled here before it parses, so a stored
// triage and every reader of one (the renderer, the web panel, plan progress)
// read exactly as before. P2 and P4 stay, as the backstop for this filler and
// the full check on a hand-written `result.json`.

import { isRecord } from '@rogo/api-schemas/primitives';

import type { PlanningTriageGateContext } from './gate.js';
import { submitPlanningTriageSchema } from './schema.js';

// Sets both fields, replacing whatever the model sent: neither is advertised,
// so a value that still arrives could only have been refused for disagreeing
// with this one. Pure: the input is never mutated.
export function normalisePlanningTriage(
  raw: Record<string, unknown>,
  ctx: Pick<PlanningTriageGateContext, 'designWasSkipped'>,
): Record<string, unknown> {
  return fillThinnestSlice({ ...raw, designWasSkipped: ctx.designWasSkipped });
}

// Only where the shape is the one the schema expects — a `thinnestSlice`
// object, and a first phase carrying a string id. Anything else is left for
// the schema to refuse on the field the model actually wrote (`phases`,
// `thinnestSlice`), not on one it was never asked for.
function fillThinnestSlice(raw: Record<string, unknown>): Record<string, unknown> {
  const slice = raw['thinnestSlice'];
  const firstId = firstPhaseId(raw['phases']);
  if (!isRecord(slice) || firstId === undefined) return raw;
  return { ...raw, thinnestSlice: { ...slice, phaseId: firstId } };
}

function firstPhaseId(phases: unknown): string | undefined {
  if (!Array.isArray(phases)) return undefined;
  const first: unknown = phases[0];
  if (!isRecord(first)) return undefined;
  const id = first['id'];
  return typeof id === 'string' ? id : undefined;
}

// ── the advertised shape ────────────────────────────────────────────────────

const storedSlice = submitPlanningTriageSchema.shape.thinnestSlice;

// `submitPlanningTriageSchema` minus `designWasSkipped` and
// `thinnestSlice.phaseId` — what the prompt's output schema shows and what the
// submit tool advertises. `why` is the stored field itself, so its cap is the
// one the gate holds.
export const advertisedPlanningTriageSchema = submitPlanningTriageSchema
  .omit({ designWasSkipped: true })
  .extend({
    thinnestSlice: storedSlice
      .omit({ phaseId: true })
      .describe(
        'Why the FIRST phase is the thinnest end-to-end slice. The first phase always is: ' +
          'Rogo names it, so order `phases` accordingly and send no phaseId.',
      ),
  });
