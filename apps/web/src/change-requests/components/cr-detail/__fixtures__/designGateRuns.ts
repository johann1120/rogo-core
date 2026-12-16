// A change request whose gates sent work back to producers that have steps of their own
// (_plans/activity-data-model.md 5.3), placed by the run tree: the architect designs in its own
// step, the design review rejects in round 1 and the architect revises IN THE GATE's round 2;
// phase 1's developer builds in its own step, its code review rejects in round 1 and the
// developer fixes IN THE GATE's round 2. The revisions are the gates' seats, not the producers'
// own steps.

import { round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  activityStep,
  childStep,
  definition,
  gateStep,
  phase,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';

export const ARCHITECT = activityStep({
  id: 's0',
  stepIndex: 0,
  activityType: 'solution_architect',
});
export const DESIGN_REVIEW = gateStep({
  id: 's1',
  stepIndex: 1,
  config: {
    producerActivityType: 'solution_architect',
    validatorActivityTypes: ['design_review'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});
const IMPLEMENTATION = childStep({ id: 's2', stepIndex: 2 });
export const DEVELOP = activityStep({ id: 'p0', stepIndex: 0, activityType: 'developer' });
export const CODE_REVIEW = gateStep({
  id: 'p1',
  stepIndex: 1,
  config: {
    producerActivityType: 'developer',
    validatorActivityTypes: ['local_verification', 'code_review_l2'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});

export const PHASE = 'phase-row-1';

// A record told its gate cycle and attempt, as the executor persists it.
function at(
  id: string,
  activityType: string,
  cycle: number | null,
  attemptNumber: number,
  phaseId: string | null = null,
): ActivityRecordRow {
  return record({
    id,
    activityType,
    phaseId,
    attemptNumber,
    ...(cycle !== null && { inputData: { parameters: { cycle } } }),
  });
}

// The architect's own design, and its revise in the design review's round 2 (a fourth attempt,
// so a card says which one it shows).
export const firstDesign = at('arch-1', 'solution_architect', null, 1);
const review1 = at('dr-1', 'design_review', 1, 1);
export const revisedDesign = at('arch-2', 'solution_architect', 2, 4);
const review2 = at('dr-2', 'design_review', 2, 1);
const firstBuild = at('dev-1', 'developer', null, 1, PHASE);
const check1 = at('lv-1', 'local_verification', 1, 1, PHASE);
const code1 = at('cr-1', 'code_review_l2', 1, 1, PHASE);
export const fix = at('dev-2', 'developer', 2, 4, PHASE);
const check2 = at('lv-2', 'local_verification', 2, 1, PHASE);
const code2 = at('cr-2', 'code_review_l2', 2, 1, PHASE);

const LABELS = [
  { activityType: 'solution_architect', displayName: 'Solution Architect' },
  { activityType: 'design_review', displayName: 'Design Review' },
  { activityType: 'developer', displayName: 'Developer' },
  { activityType: 'local_verification', displayName: 'Local Verification' },
  { activityType: 'code_review_l2', displayName: 'Code Review L2' },
];

export function designGateRuns(over?: Partial<CrSnapshot>): CrSnapshot {
  const phaseStep = runStep('phase-1', [round('r-phase-1', 1, [], { phaseId: PHASE })], {
    kind: 'phase',
    phaseNumber: 1,
  });
  const phaseRound = phaseStep.rounds[0];
  if (phaseRound === undefined) throw new Error('no phase round');
  phaseRound.childSteps = [
    runStep('p0', [round('r-dev', 1, [firstBuild], { phaseId: PHASE })]),
    runStep(
      'p1',
      [
        round('r-cr-1', 1, [check1, code1], { phaseId: PHASE, gateCycle: 1 }),
        round('r-cr-2', 2, [fix, check2, code2], { phaseId: PHASE, gateCycle: 2 }),
      ],
      { kind: 'gate_cycle' },
    ),
  ];
  return snapshot({
    workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW, IMPLEMENTATION]),
    phaseWorkflowDefinition: definition([DEVELOP, CODE_REVIEW]),
    phases: [
      {
        phase: phase({ id: PHASE, phaseNumber: 1 }),
        activityRecords: [firstBuild, check1, code1, fix, check2, code2],
      },
    ],
    crActivityRecords: [firstDesign, review1, revisedDesign, review2],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r-arch', 1, [firstDesign])]),
          runStep(
            's1',
            [
              round('r-dr-1', 1, [review1], { gateCycle: 1 }),
              round('r-dr-2', 2, [revisedDesign, review2], { gateCycle: 2 }),
            ],
            { kind: 'gate_cycle' },
          ),
          runStep('s2', [round('r-impl', 1, [], { childSteps: [phaseStep] })], {
            kind: 'child_workflow',
          }),
        ],
        { current: true },
      ),
    ],
    currentRunId: 'run-1',
    unplaced: [],
    activities: LABELS,
    ...over,
  });
}
