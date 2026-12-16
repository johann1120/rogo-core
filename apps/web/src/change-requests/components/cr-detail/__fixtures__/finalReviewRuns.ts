// A change request on its second run (_plans/activity-data-model.md 5.3), for the run tree specs:
// run 1 ended on a restart after its design and one final review round; run 2 (current) designed
// again, ran two phases — a developer in each, phase 1's code review checked once — and a final
// review of three rounds: round 1 checks and reviews, rounds 2 and 3 open on the developer's fix.
// Both runs' records are on the wire; only the tree says which run each is.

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

export const DESIGN = activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' });
export const IMPLEMENTATION = childStep({ id: 's1', stepIndex: 1 });
export const FINAL_REVIEW = gateStep({
  id: 's2',
  stepIndex: 2,
  config: {
    producerActivityType: 'developer',
    validatorActivityTypes: ['local_verification', 'cr_reviewer'],
    maxCycles: 4,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});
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

export const P1 = 'phase-row-1';
export const P2 = 'phase-row-2';

// A record told its gate cycle, as the executor persists it.
export function at(
  id: string,
  activityType: string,
  cycle: number | null,
  phaseId: string | null = null,
) {
  return record({
    id,
    activityType,
    phaseId,
    ...(cycle !== null && { inputData: { parameters: { cycle } } }),
  });
}

// Run 1, ended by a restart: a design and a final review round the new run never ran again.
const oldDesign = at('old-design', 'solution_architect', null);
const oldReview = at('old-review', 'cr_reviewer', 7);
const oldFix = at('old-fix', 'developer', 7);

const LABELS = [
  { activityType: 'solution_architect', displayName: 'Solution Architect' },
  { activityType: 'developer', displayName: 'Developer' },
  { activityType: 'local_verification', displayName: 'Local Verification' },
  { activityType: 'cr_reviewer', displayName: 'Final Reviewer' },
];

// Run 2, current.
export const design = at('design', 'solution_architect', null);
const devP1 = at('dev-p1', 'developer', null, P1);
const lvP1 = at('lv-p1', 'local_verification', 1, P1);
const devP2 = at('dev-p2', 'developer', null, P2);
// The final review: round 1 checks and reviews; rounds 2 and 3 open on the developer's fix.
export const finalRounds: ActivityRecordRow[][] = [
  [at('lv-f1', 'local_verification', 1), at('rev-f1', 'cr_reviewer', 1)],
  [
    at('dev-f2', 'developer', 2),
    at('lv-f2', 'local_verification', 2),
    at('rev-f2', 'cr_reviewer', 2),
  ],
  [
    at('dev-f3', 'developer', 3),
    at('lv-f3', 'local_verification', 3),
    at('rev-f3', 'cr_reviewer', 3),
  ],
];

function phaseStep(n: number, phaseId: string) {
  return runStep(`phase-${String(n)}`, [round(`r-phase-${String(n)}`, 1, [], { phaseId })], {
    kind: 'phase',
    phaseNumber: n,
  });
}

export function twoRunSnapshot(over?: Partial<CrSnapshot>): CrSnapshot {
  const phase1 = phaseStep(1, P1);
  const phase1Round = phase1.rounds[0];
  if (phase1Round === undefined) throw new Error('no phase round');
  phase1Round.childSteps = [
    runStep('p0', [round('r-p1-dev', 1, [devP1], { phaseId: P1 })]),
    runStep('p1', [round('r-p1-review', 1, [lvP1], { phaseId: P1, gateCycle: 1 })], {
      kind: 'gate_cycle',
    }),
  ];
  const phase2 = phaseStep(2, P2);
  const phase2Round = phase2.rounds[0];
  if (phase2Round === undefined) throw new Error('no phase round');
  phase2Round.childSteps = [runStep('p0', [round('r-p2-dev', 1, [devP2], { phaseId: P2 })])];

  return snapshot({
    workflowDefinition: definition([DESIGN, IMPLEMENTATION, FINAL_REVIEW]),
    phaseWorkflowDefinition: definition([DEVELOP, CODE_REVIEW]),
    phases: [
      { phase: phase({ id: P1, phaseNumber: 1 }), activityRecords: [devP1, lvP1] },
      { phase: phase({ id: P2, phaseNumber: 2 }), activityRecords: [devP2] },
    ],
    // The earlier run's records are on the wire too: only the tree says they are not this run's.
    crActivityRecords: [oldDesign, oldReview, design, ...finalRounds.flat()],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r1-design', 1, [oldDesign])]),
          runStep('s2', [round('r1-final', 1, [oldReview], { gateCycle: 7 })], {
            kind: 'gate_cycle',
          }),
        ],
        { endedAt: '2026-01-01T01:00:00Z', endReason: 'restarted' },
      ),
      run(
        'run-2',
        2,
        [
          runStep('s0', [round('r2-design', 1, [design])]),
          runStep('s1', [round('r2-impl', 1, [], { childSteps: [phase1, phase2] })], {
            kind: 'child_workflow',
          }),
          runStep(
            's2',
            finalRounds.map((records, i) =>
              round(`r2-final-${String(i + 1)}`, i + 1, records, { gateCycle: i + 1 }),
            ),
            { kind: 'gate_cycle' },
          ),
        ],
        { current: true },
      ),
    ],
    currentRunId: 'run-2',
    unplaced: [],
    activities: LABELS,
    ...over,
  });
}

// The same change request just restarted: run 2 has designed again and reached nothing else, so
// the final review of run 1 is no step of the current run.
export function restartedAtDesign(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([DESIGN, IMPLEMENTATION, FINAL_REVIEW]),
    phaseWorkflowDefinition: definition([DEVELOP, CODE_REVIEW]),
    crActivityRecords: [oldDesign, oldFix, oldReview, design],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r1-design', 1, [oldDesign])]),
          runStep('s2', [round('r1-final', 1, [oldFix, oldReview], { gateCycle: 7 })], {
            kind: 'gate_cycle',
          }),
        ],
        { endedAt: '2026-01-01T01:00:00Z', endReason: 'restarted' },
      ),
      run('run-2', 2, [runStep('s0', [round('r2-design', 1, [design])])], { current: true }),
    ],
    currentRunId: 'run-2',
    unplaced: [],
    activities: LABELS,
    ...over,
  });
}

// The snapshot as an api from before the run tree serves it: no runs, no current run.
export function withoutRunTree(snap: CrSnapshot): CrSnapshot {
  const copy = { ...snap };
  delete copy.runs;
  delete copy.currentRunId;
  delete copy.unplaced;
  return copy;
}
