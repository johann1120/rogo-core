// J5 — the game-day scenario library. Composes J1 (seeded workloads over the real
// interpreter), J3 (the port-fault policies), and J4 (the invariant oracle as the
// pass/fail gate). Two kinds:
//   • 'sim'   — runs NOW through the J1 harness (Node-only), asserting the CR
//               reaches the expected terminal AND every J4 invariant holds.
//   • 'infra' — an operator game-day on the isolated e2e stack (see
//               INFRA_GAME_DAY_SCENARIOS in src): a validated PORT_FAULT_INJECTION
//               policy + runbook, staged by `pnpm gameday`.

import type { CrStatus } from '../../src/change-requests/core/domain/workflow.js';

import type { SimPlan } from './_harness.js';

export interface SimScenario {
  kind: 'sim';
  name: string;
  description: string;
  plan: SimPlan;
  expect: CrStatus;
}

function plan(seed: number, scenario: SimPlan['scenario'], targetStep: number): SimPlan {
  return { seed, scenario, targetStep };
}

export const SIM_GAME_DAY_SCENARIOS: readonly SimScenario[] = [
  {
    kind: 'sim',
    name: 'clean-run',
    description: 'A CR with no faults walks every phase to completion.',
    plan: plan(1001, 'complete', 0),
    expect: 'completed',
  },
  {
    kind: 'sim',
    name: 'agent-step-failure',
    description:
      'An agent step fails mid-design; the CR PARKS with the reason (never fails), the operator resumes, it completes.',
    plan: plan(1002, 'fail', 1),
    expect: 'completed',
  },
  {
    kind: 'sim',
    name: 'operator-block-then-resume',
    description: 'A step blocks for a human; the operator resumes and the CR completes.',
    plan: plan(1003, 'block', 2),
    expect: 'completed',
  },
  {
    kind: 'sim',
    name: 'cancel-mid-implementation',
    description: 'A cancel lands while implementing; the CR reaches cancelled and cleans up.',
    plan: plan(1004, 'cancel', 4),
    expect: 'cancelled',
  },
  {
    kind: 'sim',
    name: 'pause-resume-late',
    description: 'A pause parks the CR near final review; a resume drives it to completion.',
    plan: plan(1005, 'pause', 5),
    expect: 'completed',
  },
];

// Re-export the src infra library so the runner has a single import site.
export {
  INFRA_GAME_DAY_SCENARIOS,
  type InfraGameDayScenario,
} from '../../src/platform/features/invariants/gameDayScenarios.js';
