import type { CrProgressState } from '@rogo/api-schemas';

import { CrStateInvariantError } from './assert.js';

export interface CrPipelineStep {
  key: string;
  crStepKey: string;
  phaseId: string | null;
}
export interface CrPipeline {
  steps: readonly CrPipelineStep[];
  stopStepKey?: string | null;
}

// Array positions establish total pipeline order. Numeric step indices are scoped to a
// definition and are never compared between CR and phase steps.
export function pipelineOf(state: CrProgressState): CrPipeline {
  const entries = Object.entries(state.steps);
  const cr = entries
    .filter(([key]) => key.startsWith('cr/'))
    .toSorted((a, b) => a[1].stepIndex - b[1].stepIndex);
  const steps: CrPipelineStep[] = [];
  let expanded = false;
  for (const [key, step] of cr) {
    steps.push({ key, crStepKey: key, phaseId: null });
    if (step.kind !== 'child_workflow') continue;
    if (expanded && state.phases.length > 0)
      throw new CrStateInvariantError('phase ownership is ambiguous between child workflows');
    expanded = true;
    for (const phase of state.phases) {
      const phaseSteps = entries
        .filter(([phaseKey]) => phaseKey.startsWith(`phase:${phase.id}/`))
        .toSorted((a, b) => a[1].stepIndex - b[1].stepIndex);
      steps.push(
        ...phaseSteps.map(([phaseKey]) => ({ key: phaseKey, crStepKey: key, phaseId: phase.id })),
      );
    }
  }
  if (steps.length !== entries.length)
    throw new CrStateInvariantError('pipeline does not own every state step');
  return { steps, stopStepKey: state.control.stop.at };
}
