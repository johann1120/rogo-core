import type { CrState } from '@rogo/api-schemas';
import { parseStepKey } from '../deliverables/layout.js';
import type { StepInRow } from '../ports/StepIns.port.js';
import { currentStepKey } from '../state/status.js';

// A state-change event only wakes the consumer. Ownership comes from the live checkpoint,
// including the short handoff between the executor stopping and the workflow writing its park.
// The step's records are the snapshot's (one-cr-store 8.4: read from the attempts' placement).
export function stepInStillOwned(state: CrState, row: StepInRow): boolean {
  if (state.crId !== row.changeRequestId)
    throw new Error('Step-in checkpoint belongs to another CR');
  if (state.lifecycle.kind !== 'active') return false;
  const park = state.park;
  if (
    park?.kind === 'stepped_in' &&
    [park.sourceRef, ...(park.sourceRefs ?? [])].some(
      (ref) => ref?.kind === 'step_in' && ref.id === row.id,
    )
  )
    return true;
  const key = currentStepKey(state);
  const step = key === null ? undefined : new Map(Object.entries(state.steps)).get(key);
  const slot = parseStepKey(row.stepKey);
  if (
    step === undefined ||
    slot === null ||
    state.position.phaseId !== row.phaseId ||
    (row.outcome === 'stopped' && slot.cycle !== state.position.cycle)
  )
    return false;
  // A carried-on session may be claimed by the same owning slot in a later cycle. A stopped
  // attempt belongs to its original physical cycle. Both can be blocked briefly without a park.
  const handoff = step.status === 'blocked' && park === null;
  const running =
    step.status === 'running' &&
    (park === null || ['verdict_wait', 'ask_wait', 'stepped_in'].includes(park.kind));
  if (!handoff && !running) return false;
  return step.recordIds.includes(row.activityRecordId);
}
