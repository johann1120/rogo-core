// The final review's fix (final-review-sends-fixes-to-developer 2.1, 2.3): a developer revise that
// runs with no phase — at change-request scope, sent back by the final gate with a failed list.
// It is told `finalFix: true`: derived here from the run (no phase, a revise), or from the step's
// own parameters when the workflow tells it outright. The derivation lives in one place, so the
// gate context, the told-parameter stamp and the prompt brief can never disagree about it.

import { isRecord } from '@rogo/api-schemas/primitives';

// The told parameter's key, in `stepParameters` and in the output's `toldParameters` stamp.
export const FINAL_FIX_TOLD = 'finalFix';

// What a run says about itself that decides it.
export interface FinalFixRun {
  // The implementation_phase row the run belongs to; null at change-request scope.
  phaseId: string | null | undefined;
  // Whether the run is a revise (it carries a revise base or a failed list).
  revise: boolean;
  stepParameters: Readonly<Record<string, unknown>> | undefined;
}

/** Whether this developer run is the final review's fix. */
export function isFinalFix(run: FinalFixRun): boolean {
  if (toldFinalFix(run.stepParameters)) return true;
  return (run.phaseId ?? null) === null && run.revise;
}

/** Whether `parameters` tell `finalFix: true`. */
export function toldFinalFix(parameters: unknown): boolean {
  return (
    isRecord(parameters) &&
    Object.getOwnPropertyDescriptor(parameters, FINAL_FIX_TOLD)?.value === true
  );
}

/** The prompt section a told final fix reads; null for any other run. */
export function renderFinalFixBrief(finalFix: boolean): string | null {
  if (!finalFix) return null;
  return [
    '## The final review’s fix',
    '',
    'This run is the final review’s fix, at change-request scope: the phases are done, and the final review sent back the failed entries listed under your previous work.',
    '',
    '- Fix only the failed entries, within their files. Anything else stays as it is.',
    '- There are no plan steps to report: do not call `report_step`, and leave `steps` out of your submit.',
    '- A functional area entry the check calls unused (`functional-area:functional_area_listed_unused`) is settled with `settle_functional_area`: keep it with `unusedReason`, or drop it with `dropReason`. Editing `areas.md`, `detailed-design.md` or the central list (`_rogo/functional-area-list.yaml`) does not settle it.',
    '- If a failed entry cannot be fixed without changing the design, do not edit around it: set `needsDesignChange` to the reason — which design decision stands in the way and why — and submit. The change request then parks for a person, and nothing else in that submit is applied.',
  ].join('\n');
}
