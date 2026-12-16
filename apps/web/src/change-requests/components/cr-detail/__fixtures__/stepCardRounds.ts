// A design review gate whose rounds the run tree placed, for the step card's characterization
// specs (_plans/activity-view-rework/implementation-plan.md 0.2): each review record carries its
// own document, comment, transcript and step folder, so a spec can tell which round's content a
// card shows. Variants: a redo that opened a third round back at gate cycle 1, a retry inside one
// round, a restart whose earlier run reviewed too, and a panel round (two members and their
// consolidator).

import { ref, round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  definition,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
  ticket,
} from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot, StepRoundNode } from '../../../lib/snapshotTypes';
import { ARCHITECT, DESIGN_REVIEW } from './designGateRuns';

export const REVIEW = 'design_review';

const LABELS = [
  { activityType: 'solution_architect', displayName: 'Solution Architect' },
  { activityType: REVIEW, displayName: 'Design Review' },
];

// One review run at a gate cycle, its content named after `tag` so a spec can find it.
export function review(
  id: string,
  cycle: number,
  tag: string,
  over?: Partial<ActivityRecordRow>,
): ActivityRecordRow {
  return record({
    id,
    activityType: REVIEW,
    status: 'success',
    inputData: { parameters: { cycle }, stepKey: `s1/cycle-${String(cycle)}` },
    outputData: {
      deliverablePreview: [{ path: `${tag}.md`, content: `# ${tag}\n\nbody of ${tag}` }],
    },
    comments: [
      {
        id: `comment-${id}`,
        authorType: 'agent',
        authorId: null,
        commentText: `comment of ${tag}`,
        isResolved: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    transcript: [{ turn: 1, type: 'assistant', text: `thinking of ${tag}` }],
    ...over,
  });
}

const architect = record({ id: 'arch-1', activityType: 'solution_architect' });

export const round1 = review('dr-1', 1, 'round-one');
export const round2 = review('dr-2', 2, 'round-two');
export const redoRound = review('dr-3', 1, 'round-three');

function gateSnapshot(
  rounds: readonly StepRoundNode[],
  records: readonly ActivityRecordRow[],
  over?: Partial<CrSnapshot>,
): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW]),
    crActivityRecords: [architect, ...records],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r-arch', 1, [architect])]),
          runStep('s1', [...rounds], { kind: 'gate_cycle' }),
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

/** Two rounds: round 1 at gate cycle 1, round 2 (sent back) at gate cycle 2. */
export function twoRounds(over?: Partial<CrSnapshot>): CrSnapshot {
  return gateSnapshot(
    [
      round('r-dr-1', 1, [round1], { gateCycle: 1 }),
      round('r-dr-2', 2, [round2], { gateCycle: 2 }),
    ],
    [round1, round2],
    over,
  );
}

/** The two rounds, then a redo that opened round 3 back at gate cycle 1. */
export function redone(over?: Partial<CrSnapshot>): CrSnapshot {
  return gateSnapshot(
    [
      round('r-dr-1', 1, [round1], { gateCycle: 1 }),
      round('r-dr-2', 2, [round2], { gateCycle: 2 }),
      round('r-dr-3', 3, [redoRound], {
        gateCycle: 1,
        openedBy: 'redo',
        redoRequestId: 'redo-1',
      }),
    ],
    [round1, round2, redoRound],
    over,
  );
}

export const failedTry = review('dr-2a', 2, 'round-two-first-try', {
  status: 'failed',
  errorMessage: 'agent crashed',
});
export const retry = review('dr-2b', 2, 'round-two-retry', { attemptNumber: 2 });

/** Round 2 ran twice: a failed attempt, then the retry that stood — both in the one round. */
export function retried(over?: Partial<CrSnapshot>): CrSnapshot {
  return gateSnapshot(
    [
      round('r-dr-1', 1, [round1], { gateCycle: 1 }),
      round('r-dr-2', 2, [failedTry, retry], { gateCycle: 2 }),
    ],
    [round1, failedTry, retry],
    over,
  );
}

export const asking = review('dr-ask', 1, 'round-one-provisional');
export const rerun = review('dr-rerun', 1, 'round-one-rerun', {
  inputData: {
    parameters: { cycle: 1, supersedesRecordId: 'dr-ask' },
    stepKey: 's1/cycle-1',
  },
});

/** A past CR's provisional verdict and the re-run that superseded it, in one stored round. */
export function supersededInRound(over?: Partial<CrSnapshot>): CrSnapshot {
  return gateSnapshot(
    [
      round('r-dr-1', 1, [asking, rerun], { gateCycle: 1 }),
      round('r-dr-2', 2, [round2], { gateCycle: 2 }),
    ],
    [asking, rerun, round2],
    over,
  );
}

export const oldRuns = [
  review('old-dr-1', 1, 'old-round-one'),
  review('old-dr-2', 2, 'old-round-two'),
  review('old-dr-3', 3, 'old-round-three'),
];

/** Run 1 reviewed three rounds and was restarted; run 2 (current) has reviewed two. */
export function restarted(over?: Partial<CrSnapshot>): CrSnapshot {
  const oldArchitect = record({ id: 'old-arch', activityType: 'solution_architect' });
  return snapshot({
    workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW]),
    crActivityRecords: [oldArchitect, ...oldRuns, architect, round1, round2],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r1-arch', 1, [oldArchitect])]),
          runStep(
            's1',
            oldRuns.map((r, i) =>
              round(`r1-dr-${String(i + 1)}`, i + 1, [r], { gateCycle: i + 1 }),
            ),
            { kind: 'gate_cycle' },
          ),
        ],
        { endedAt: '2026-01-01T01:00:00Z', endReason: 'restarted' },
      ),
      run(
        'run-2',
        2,
        [
          runStep('s0', [round('r2-arch', 1, [architect])]),
          runStep(
            's1',
            [
              round('r2-dr-1', 1, [round1], { gateCycle: 1 }),
              round('r2-dr-2', 2, [round2], { gateCycle: 2 }),
            ],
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

export const m1 = panelMember('m1', 1, {
  outputData: {
    payload: { verdict: 'approve' },
    decision: 'approved',
    deliverablePreview: [{ path: 'm1-review.md', content: '# m1 review\n\nbody of m1 review' }],
  },
  comments: [
    {
      id: 'comment-m1',
      authorType: 'agent',
      authorId: null,
      commentText: 'comment of m1',
      isResolved: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ],
  transcript: [{ turn: 1, type: 'assistant', text: 'thinking of m1' }],
});
export const m2 = panelMember('m2', 1, {
  outputData: { payload: { verdict: 'revise' }, decision: 'rejected' },
});
export const consolidator = panelConsolidator([m1, m2], 1, {
  status: 'success',
  outputData: { payload: { verdict: 'revise' }, decision: 'rejected' },
});

/**
 * A panel round of the review: m1 and m2, then their consolidator. The round's stored gate cycle
 * is 2 while the members' records were told cycle 1 — the card reads the round's.
 */
export function panelRound(over?: Partial<CrSnapshot>): CrSnapshot {
  return gateSnapshot(
    [
      round('r-dr-1', 1, [], {
        gateCycle: 2,
        records: [
          ref(m1, { kind: 'panel_member', key: 'm1' }),
          ref(m2, { kind: 'panel_member', key: 'm2' }),
          ref(consolidator, { kind: 'panel_consolidator', key: 'consolidator' }),
        ],
      }),
    ],
    [m1, m2, consolidator],
    over,
  );
}

/** The step's open ticket: a person's verdict on the review. */
export function reviewTicket() {
  return ticket({ activityType: REVIEW, activityRole: 'reviewer', kind: 'human' });
}

/** The panel round ran in run 1, which a restart ended; run 2 (current) reviewed once, alone. */
export function panelInEndedRun(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW]),
    crActivityRecords: [m1, m2, consolidator, architect, round1],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep(
            's1',
            [
              round('r1-dr-1', 1, [], {
                gateCycle: 1,
                records: [
                  ref(m1, { kind: 'panel_member', key: 'm1' }),
                  ref(m2, { kind: 'panel_member', key: 'm2' }),
                  ref(consolidator, { kind: 'panel_consolidator', key: 'consolidator' }),
                ],
              }),
            ],
            { kind: 'gate_cycle' },
          ),
        ],
        { endedAt: '2026-01-01T01:00:00Z', endReason: 'restarted' },
      ),
      run(
        'run-2',
        2,
        [
          runStep('s0', [round('r2-arch', 1, [architect])]),
          runStep('s1', [round('r2-dr-1', 1, [round1], { gateCycle: 1 })], { kind: 'gate_cycle' }),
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
