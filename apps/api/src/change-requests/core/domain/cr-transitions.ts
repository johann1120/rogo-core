// Allowed CR status transitions. Superset of
// _docs/mvp_design_workflow_engine.md §4.3 — adds `* → failed` for every
// non-terminal state the design doc omits (draft, design_review, plan_review,
// blocked), so `handleTerminal` in the CR workflow always has a valid path
// (P5-D24).

import type { CrStatus } from './workflow.js';

export interface CrTransition {
  from: CrStatus;
  to: CrStatus;
  event: string;
}

const PIPELINE_ORDER: readonly CrStatus[] = [
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
];

// A person stepping into a running step (04-join-any-session): from every pipeline status and
// `requirements`, into `stepped_in`; carry on back to any of them (the step the person stepped
// into is the one that runs again); and a redo back to any of them too.
const STEPPABLE: readonly CrStatus[] = ['requirements', ...PIPELINE_ORDER];

function stepInEdges(): CrTransition[] {
  return STEPPABLE.flatMap((status) => [
    { from: status, to: 'stepped_in' as const, event: 'step_in' },
    { from: 'stepped_in' as const, to: status, event: 'carry_on' },
  ]);
}

// A redo goes back to the step a person picked: from a step status to any earlier one,
// `requirements` included (`CrRecovery.redoFrom`, _plans/one-redo-always-available.md). A parked
// or paused change request is redone too: from `blocked` or `paused` into any step status (the
// `blocked` ones a resolve does not already name).
function redoEdges(): CrTransition[] {
  const edges: CrTransition[] = [];
  for (const [i, from] of STEPPABLE.entries()) {
    for (const to of STEPPABLE.slice(0, i)) edges.push({ from, to, event: 'redo' });
  }
  edges.push(
    { from: 'blocked', to: 'requirements', event: 'redo' },
    ...STEPPABLE.map((to) => ({ from: 'paused' as const, to, event: 'redo' })),
  );
  return edges;
}

// A failed or cancelled change request restarted or redone (`CrRecovery.redoFrom`, Restart
// being its first step; `clearFor`'s `recover_restart`) goes into its next generation at its first step, or
// at a redo's step: from `failed` or `cancelled` into any step status. The only edges out of a
// terminal status; nothing leaves `completed`.
function restartEdges(): CrTransition[] {
  return (['failed', 'cancelled'] as const).flatMap((from) =>
    STEPPABLE.map((to) => ({ from, to, event: 'recover_restart' })),
  );
}

export const CR_TRANSITIONS: readonly CrTransition[] = Object.freeze([
  // ── Happy path ─────────────────────────────────────────────────────────
  { from: 'draft', to: 'requirements', event: 'start' },
  { from: 'requirements', to: 'design', event: 'requirements_submitted' },
  { from: 'design', to: 'design_review', event: 'design_created' },
  { from: 'design_review', to: 'planning', event: 'design_approved' },
  { from: 'design_review', to: 'design', event: 'design_rejected' },
  { from: 'planning', to: 'plan_review', event: 'plan_created' },
  { from: 'plan_review', to: 'implementation', event: 'plan_approved' },
  { from: 'plan_review', to: 'planning', event: 'plan_rejected' },
  { from: 'implementation', to: 'final_review', event: 'all_phases_complete' },
  { from: 'final_review', to: 'completed', event: 'final_approved' },

  // ── Blocked (system-initiated) ─────────────────────────────────────────
  { from: 'design', to: 'blocked', event: 'max_retries_exceeded' },
  { from: 'design_review', to: 'blocked', event: 'max_gate_cycles_exceeded' },
  { from: 'planning', to: 'blocked', event: 'max_retries_exceeded' },
  { from: 'plan_review', to: 'blocked', event: 'max_gate_cycles_exceeded' },
  { from: 'implementation', to: 'blocked', event: 'phase_blocked' },
  { from: 'final_review', to: 'blocked', event: 'final_review_failed' },

  // ── Resume from blocked ────────────────────────────────────────────────
  { from: 'blocked', to: 'design', event: 'resolve' },
  { from: 'blocked', to: 'design_review', event: 'resolve' },
  { from: 'blocked', to: 'planning', event: 'resolve' },
  { from: 'blocked', to: 'plan_review', event: 'resolve' },
  { from: 'blocked', to: 'implementation', event: 'resolve' },
  { from: 'blocked', to: 'final_review', event: 'resolve' },

  // ── Operator redo (architecture-review Phase 5) ────────────────────────
  // "Go back to this step and run forward": from any pipeline status to any
  // EARLIER pipeline status. Resume-from-block already covers `blocked →
  // <step>`; these are the direct jumps a redo makes on a running CR.
  ...redoEdges(),
  // ── Pause from any active state ────────────────────────────────────────
  { from: 'requirements', to: 'paused', event: 'pause' },
  { from: 'design', to: 'paused', event: 'pause' },
  { from: 'design_review', to: 'paused', event: 'pause' },
  { from: 'planning', to: 'paused', event: 'pause' },
  { from: 'plan_review', to: 'paused', event: 'pause' },
  { from: 'implementation', to: 'paused', event: 'pause' },
  { from: 'final_review', to: 'paused', event: 'pause' },
  { from: 'blocked', to: 'paused', event: 'pause' },

  // ── Resume from paused ─────────────────────────────────────────────────
  { from: 'paused', to: 'requirements', event: 'resume' },
  { from: 'paused', to: 'design', event: 'resume' },
  { from: 'paused', to: 'design_review', event: 'resume' },
  { from: 'paused', to: 'planning', event: 'resume' },
  { from: 'paused', to: 'plan_review', event: 'resume' },
  { from: 'paused', to: 'implementation', event: 'resume' },
  { from: 'paused', to: 'final_review', event: 'resume' },
  { from: 'paused', to: 'blocked', event: 'resume' },

  // ── Step in (04-join-any-session) ──────────────────────────────────────
  // In and back out (`stepInEdges`; a redo out of it is a `carry_on` edge to an earlier status
  // too), and the pause, cancel and failure every active status has. Never to `blocked`: a
  // step-in is no park.
  ...stepInEdges(),
  { from: 'stepped_in', to: 'paused', event: 'pause' },
  { from: 'paused', to: 'stepped_in', event: 'resume' },
  { from: 'stepped_in', to: 'cancelled', event: 'cancel' },
  { from: 'stepped_in', to: 'failed', event: 'unrecoverable_error' },

  // ── Cancel from any non-terminal state ─────────────────────────────────
  { from: 'draft', to: 'cancelled', event: 'cancel' },
  { from: 'requirements', to: 'cancelled', event: 'cancel' },
  { from: 'design', to: 'cancelled', event: 'cancel' },
  { from: 'design_review', to: 'cancelled', event: 'cancel' },
  { from: 'planning', to: 'cancelled', event: 'cancel' },
  { from: 'plan_review', to: 'cancelled', event: 'cancel' },
  { from: 'implementation', to: 'cancelled', event: 'cancel' },
  { from: 'final_review', to: 'cancelled', event: 'cancel' },
  { from: 'blocked', to: 'cancelled', event: 'cancel' },
  { from: 'paused', to: 'cancelled', event: 'cancel' },

  // ── Failed (P5-D24 — superset of the design doc) ───────────────────────
  { from: 'draft', to: 'failed', event: 'unrecoverable_error' },
  { from: 'requirements', to: 'failed', event: 'unrecoverable_error' },
  { from: 'design', to: 'failed', event: 'unrecoverable_error' },
  { from: 'design_review', to: 'failed', event: 'unrecoverable_error' },
  { from: 'planning', to: 'failed', event: 'unrecoverable_error' },
  { from: 'plan_review', to: 'failed', event: 'unrecoverable_error' },
  { from: 'implementation', to: 'failed', event: 'unrecoverable_error' },
  { from: 'final_review', to: 'failed', event: 'unrecoverable_error' },
  { from: 'blocked', to: 'failed', event: 'unrecoverable_error' },
  { from: 'paused', to: 'failed', event: 'unrecoverable_error' },

  // ── Restart of a failed or cancelled CR (next generation) ──────────────
  ...restartEdges(),
]);

export function isValidTransition(from: CrStatus, to: CrStatus): boolean {
  return CR_TRANSITIONS.some((t) => t.from === from && t.to === to);
}
