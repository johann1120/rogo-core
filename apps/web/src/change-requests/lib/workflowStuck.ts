// Phase 10 — a stuck workflow (Temporal cannot replay its history) accepts
// every signal and executes none. The controls stay on screen, greyed, with
// the same reason on each; hiding them would read as "nothing to do here".

import type { CrSnapshot } from './snapshotTypes';

export function isWorkflowStuck(snapshot: Pick<CrSnapshot, 'health'>): boolean {
  return snapshot.health?.stuck === true;
}

export const STUCK_CONTROL_TITLE =
  'The workflow is stuck — it cannot replay its history, so this would be accepted and never run.';
