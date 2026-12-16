import type { CrProgressState } from '@rogo/api-schemas';

import { phaseStepId } from '../deliverables/layout.js';

// Canonical state keys are converted once at the side-effect boundary. A panel's every seat
// and every round share this workflow-step prefix; earlier steps keep their anchors and notes.
export function clearedStepPrefixes(state: CrProgressState, keys: readonly string[]): string[] {
  return [
    ...new Set(
      keys.map((key) => {
        const slash = key.indexOf('/');
        const rowId = key.slice(slash + 1);
        if (key.startsWith('cr/')) return rowId;
        const phaseId = key.slice(6, slash);
        const phase = state.phases.find((candidate) => candidate.id === phaseId);
        if (phase === undefined) throw new Error('Clearing scope names an unknown phase');
        return phaseStepId(phase.number, rowId);
      }),
    ),
  ];
}
