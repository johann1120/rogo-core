// Allowed ImplementationPhase status transitions. Small enough to keep
// inline (no rich event-named edges like CR).

import type { PhaseStatus } from './workflow.js';

export interface PhaseTransition {
  from: PhaseStatus;
  to: PhaseStatus;
  event: string;
}

export const PHASE_TRANSITIONS: readonly PhaseTransition[] = Object.freeze([
  { from: 'pending', to: 'in_progress', event: 'phase_started' },
  { from: 'in_progress', to: 'completed', event: 'all_steps_complete' },
  { from: 'in_progress', to: 'failed', event: 'step_failed_retry_exhausted' },
  { from: 'in_progress', to: 'blocked', event: 'step_blocked' },
  { from: 'in_progress', to: 'cancelled', event: 'parent_cancelled' },
  { from: 'blocked', to: 'cancelled', event: 'parent_cancelled' },
  { from: 'blocked', to: 'failed', event: 'unrecoverable_error_during_wait' },
  // Phase 9b — a blocked phase resumes in place once a human verdict (or
  // operator resume) arrives at the child workflow; the step then re-runs.
  { from: 'blocked', to: 'in_progress', event: 'resume' },
]);

export function isValidPhaseTransition(from: PhaseStatus, to: PhaseStatus): boolean {
  return PHASE_TRANSITIONS.some((t) => t.from === from && t.to === to);
}
