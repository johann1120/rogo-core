// The release plan's lossless repair (`StructuredContract.normalise`,
// pipeline-efficiency #4b) and the shape the planner is asked for with it — a
// pair, like planning triage's `server-filled.ts`.
//
// The planner picks work beyond code from the numbered list
// (`beyond-code.ts`) and sends ids; `normalise` writes the listed text in
// their place, so the stored payload — and every reader of a plan — keeps
// exactly its shape. An entry naming no listed id or text is left as sent, for
// the gate to refuse with the list. A claim's `subject.path` is repaired to a
// repo path, as the detailed design's is (verified-review-cycle 11.2).

import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { claimSubjectsRepaired } from '../detailed-design/normalise.js';
import type { BeyondCodeEntry } from './beyond-code.js';
import { listedEntry } from './beyond-code.js';
import type { ReleasePlanGateContext } from './gate.js';
import {
  RELEASE_PLAN_PHASES_DESCRIBE,
  releasePlanPhaseSchema,
  type releasePlanSchemas,
  stepSchema,
  submitReleasePlanSchema,
} from './schema.js';

export function normaliseReleasePlan(
  raw: Record<string, unknown>,
  ctx: Pick<ReleasePlanGateContext, 'beyondCodeList'>,
): Record<string, unknown> {
  const phases = raw['phases'];
  const claims = claimSubjectsRepaired(raw);
  if (!Array.isArray(phases) && claims.claims === undefined) return raw;
  return {
    ...raw,
    ...(Array.isArray(phases) && {
      phases: phases.map((phase: unknown) => expandPhase(phase, ctx.beyondCodeList)),
    }),
    ...claims,
  };
}

function expandPhase(phase: unknown, listed: readonly BeyondCodeEntry[]): unknown {
  if (!isRecord(phase)) return phase;
  const entries = phase['beyondCode'];
  if (!Array.isArray(entries)) return phase;
  return {
    ...phase,
    beyondCode: entries.map((entry: unknown) =>
      typeof entry === 'string' ? (listedEntry(entry, listed)?.text ?? entry) : entry,
    ),
  };
}

// ── the advertised shape ────────────────────────────────────────────────────

// The submit schema with a phase's `beyondCode` asked for as ids, built from one set of the
// release plan's schemas (`releasePlanSchemas(caps)`): a run whose change request froze another
// cap advertises that cap (settings-registry 5.1). The entry type and its cap are the stored
// ones: an exact text still passes. A revise's `fixes` is never asked for in a whole submit.
export function advertisedReleasePlanSchemaFor(
  s: Pick<ReturnType<typeof releasePlanSchemas>, 'step' | 'phase' | 'submit'>,
) {
  return fileReleasePlanSchemaFor(s).extend({
    phases: z
      .array(
        askedPhase(s.phase).extend({
          beyondCode: s.phase.shape.beyondCode.describe(
            'Work beyond code this phase carries, by id from the work-beyond-code list in the ' +
              "message (BC1, BC2, …) — the detailed design's work that is not a file. Rogo " +
              'stores each entry as listed. Only listed entries: one the list never named is ' +
              'refused, and when it names none this stays empty. Put every entry in the phase ' +
              'that owns the work.',
          ),
        }),
      )
      .min(1)
      .describe(RELEASE_PLAN_PHASES_DESCRIBE),
  });
}

// The whole plan as a `result.json` author is shown it: the submit schema without a revise's
// `fixes` (obligation-list-review-and-scoped-revision 3.2), which only a revise envelope carries.
export function fileReleasePlanSchemaFor(
  s: Pick<ReturnType<typeof releasePlanSchemas>, 'phase' | 'submit'>,
) {
  return s.submit.omit({ fixes: true, responses: true, responseBase: true }).extend({
    phases: z.array(askedPhase(s.phase)).min(1).describe(RELEASE_PLAN_PHASES_DESCRIBE),
  });
}

// A phase as the planner is asked for it: without `standaloneReason` (06) — `splitReason` took its
// place. The submit still parses the key, unasked, so a revise of a plan accepted before 06 keeps
// an untouched phase exactly as its base has it (`whatChanged` compares them whole).
function askedPhase(phase: ReturnType<typeof releasePlanSchemas>['phase']) {
  return phase.omit({ standaloneReason: true });
}

// At the default caps, from the default instances — what the registered contract advertises.
export const advertisedReleasePlanSchema = advertisedReleasePlanSchemaFor({
  step: stepSchema,
  phase: releasePlanPhaseSchema,
  submit: submitReleasePlanSchema,
});

// The file shape at the default caps — what the registered contract shows a file-mode author.
export const fileReleasePlanSchema = fileReleasePlanSchemaFor({
  phase: releasePlanPhaseSchema,
  submit: submitReleasePlanSchema,
});
