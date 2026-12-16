// Part `step_ins` (_plans/mvp-rework/04-join-any-session.md, "Audit and run audit"): the CR's
// step-ins as `change_requests.step_ins` keeps them — who stepped into which run, in what mode,
// how long the run took to stop, whether it was carried on and whether the carried-on run resumed
// the session. Read by the run audit's `steps.stepped_in@1`. A CR nobody stepped into has no part:
// the check reads that as none.

import { jsonPart } from '../domain/part.js';
import type { StepInSource } from '../ports/RunSources.port.js';
import { type Assembled, type CrAssembler, type CrInput, NOTHING } from './assembler.js';

export const STEP_INS_KIND = 'step_ins';
// The part's role in the manifest.
export const STEP_INS_ROLE = 'step-ins';

export function stepInsAssembler(source: StepInSource): CrAssembler {
  return {
    kind: STEP_INS_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const stepIns = await source.stepInsOf(changeRequestId);
      if (stepIns.length === 0) return NOTHING;
      return {
        parts: [{ role: STEP_INS_ROLE, part: jsonPart(STEP_INS_KIND, { stepIns }) }],
        gaps: [],
      };
    },
  };
}
