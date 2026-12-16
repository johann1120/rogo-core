// The phase_planner activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.
//
// A SYSTEM activity since pipeline-efficiency #3: no model runs. The system
// handler (`infrastructure/agents/system/phase-plan.ts`) renders
// `phase-plan.md` from the plan file's slice for the running phase
// (`./render.ts`). The step keeps its row and its id — row 0 of
// `PHASE_STEPS`, which the deliverables layout, the gate history and the
// cr:test seeds all key on — and the developer, the code review and the
// refutation keep reading `phase_plan_doc` where they always did.
//
// So it declares no context (the handler reads the plan file itself, and the
// phase row is on every phase context) and no prompt blocks (no prompt).
// It stays a `document` producer: that is what the step delivers, and the web
// card opens it by `documentPath`.

import type { ActivityTypeDefinition } from '../definition.js';

export const phasePlanner: ActivityTypeDefinition = {
  type: 'phase_planner',
  displayName: 'Phase Planner',
  mode: 'system',
  role: 'planner',
  outputShape: 'document',
  stage: 'implementation',
  live: true,
  contextRequirements: [],
  // Lays out one phase of the release plan for the developer.
  concerns: ['process'],
};
