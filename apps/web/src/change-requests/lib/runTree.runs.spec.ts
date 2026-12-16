// The runs a change request's page reads (_plans/activity-view-rework, 1.2): the run that shipped,
// any run's step, a round's own placement and cost, and a round's upstream as of that round — all
// through the one run tree reader, and today's answers where there is no tree to read.

import { describe, expect, it } from 'vitest';
import { ref, round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import { definition, phase, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { rollupWithUsage } from '@/shared/lib/__fixtures__/usage';

import {
  at,
  CODE_REVIEW,
  DESIGN,
  DEVELOP,
  design,
  FINAL_REVIEW,
  finalRounds,
  IMPLEMENTATION,
  twoRunSnapshot,
  withoutRunTree,
} from '../components/cr-detail/__fixtures__/finalReviewRuns';
import { runTreeReader } from './runTree';
import type { ActivityRecordRow, CostRollup, CrSnapshot } from './snapshotTypes';

const ids = (records: readonly ActivityRecordRow[]) => records.map((r) => r.id);

const closer = (id: string, prUrl: string | null, status = 'success') =>
  record({ id, activityType: 'cr_closer', status, outputData: { prUrl } });

// Run 1 restarted; run 2 closed the change request with `closer`.
function closedOnRunTwo(close: ActivityRecordRow): CrSnapshot {
  const snap = twoRunSnapshot();
  const runs = (snap.runs ?? []).map((r) =>
    r.id === 'run-2'
      ? { ...r, steps: [...r.steps, runStep('s3', [round('r2-close', 1, [close])])] }
      : r,
  );
  return { ...snap, runs, crActivityRecords: [...snap.crActivityRecords, close] };
}

describe('runTreeReader — the run shown', () => {
  it('the run that shipped: run 1 restarted, run 2 closed with a pull request', () => {
    const tree = runTreeReader(closedOnRunTwo(closer('close-2', 'https://github.com/o/r/pull/7')));
    expect(tree.runs().map((r) => r.id)).toEqual(['run-2', 'run-1']);
    const shown = tree.shownRun();
    expect(shown?.run.id).toBe('run-2');
    expect(shown?.shipped).toBe(true);
  });

  it('a closer with no PR URL, or one not done, ships nothing: the current run, running', () => {
    for (const close of [
      closer('close-2', null),
      closer('close-2', '', 'success'),
      closer('close-2', 'https://x/pull/1', 'failed'),
    ]) {
      const shown = runTreeReader(closedOnRunTwo(close)).shownRun();
      expect(shown?.run.id).toBe('run-2');
      expect(shown?.shipped).toBe(false);
    }
  });

  it('the latest run that shipped wins over a later run that has not (yet)', () => {
    const snap = twoRunSnapshot();
    const close = closer('close-1', 'https://github.com/o/r/pull/3');
    const runs = (snap.runs ?? []).map((r) =>
      r.id === 'run-1'
        ? { ...r, steps: [...r.steps, runStep('s3', [round('r1-close', 1, [close])])] }
        : r,
    );
    const shown = runTreeReader({ ...snap, runs, earlierRecords: [close] }).shownRun();
    expect(shown).toMatchObject({ run: { id: 'run-1' }, shipped: true });
  });

  it('a running change request shows its current run, not shipped', () => {
    const tree = runTreeReader(twoRunSnapshot());
    expect(tree.shownRun()).toMatchObject({ run: { id: 'run-2', current: true }, shipped: false });
  });

  it('a stranded reset’s draft (runs, none current) shows the latest run', () => {
    const snap = twoRunSnapshot({ currentRunId: null });
    const runs = (snap.runs ?? []).map((r) => ({ ...r, current: false }));
    const tree = runTreeReader({ ...snap, runs });
    expect(tree.placed).toBe(false);
    expect(tree.runs().map((r) => r.number)).toEqual([2, 1]);
    expect(tree.shownRun()).toMatchObject({ run: { id: 'run-2' }, shipped: false });
    // Its steps are still read from that run.
    expect(ids(tree.step(FINAL_REVIEW, null, 'run-2').records)).toEqual(ids(finalRounds.flat()));
    // The default step is today's draft answer: no run's record.
    expect(tree.step(FINAL_REVIEW, null).records).toEqual([]);
  });

  it('each run carries its cost', () => {
    const cost: CostRollup = rollupWithUsage({
      usd: 2.5,
      estimatedUsd: 0.5,
      records: 3,
      unpricedRecords: 0,
      unpricedKnownUsd: 0,
      // CR-17's additive fields ride through unchanged.
      unpricedKnownEstimatedUsd: 0,
      partialRecords: 0,
      tokens: { in: 4000, cached: 1000, out: 300 },
      unknownCachedSessions: 1,
    });
    const snap = twoRunSnapshot();
    const runs = (snap.runs ?? []).map((r) => (r.id === 'run-1' ? { ...r, cost } : r));
    expect(runTreeReader({ ...snap, runs }).runs()[1]?.cost).toEqual(cost);
  });
});

// Run 1's records only in `earlierRecords`, as the api serves an earlier run; run 1 also ran a
// phase whose row is gone (a re-plan or the restart superseded it).
function earlierOnly(): CrSnapshot {
  const snap = twoRunSnapshot();
  const oldDesign = at('old-design', 'solution_architect', null);
  const oldReview = at('old-review', 'cr_reviewer', 7);
  const oldDev = at('old-dev', 'developer', null, 'phase-row-gone');
  const runs = (snap.runs ?? []).map((r) =>
    r.id === 'run-1'
      ? {
          ...r,
          steps: [
            ...r.steps,
            runStep(
              's1',
              [
                round('r1-impl', 1, [], {
                  childSteps: [
                    runStep(
                      'phase-1',
                      [
                        round('r1-phase-1', 1, [], {
                          phaseId: 'phase-row-gone',
                          childSteps: [
                            runStep('p0', [
                              round('r1-p1-dev', 1, [oldDev], { phaseId: 'phase-row-gone' }),
                            ]),
                          ],
                        }),
                      ],
                      { kind: 'phase', phaseNumber: 1 },
                    ),
                  ],
                }),
              ],
              { kind: 'child_workflow' },
            ),
          ],
        }
      : r,
  );
  return {
    ...snap,
    runs,
    crActivityRecords: [design, ...finalRounds.flat()],
    earlierRecords: [oldDesign, oldReview, oldDev],
  };
}

describe('runTreeReader — a step in an earlier run', () => {
  it('reads its rounds and records from earlierRecords, the current run untouched', () => {
    const tree = runTreeReader(earlierOnly());
    const review = tree.step(FINAL_REVIEW, null, 'run-1');
    expect(review.source).toBe('run_tree');
    expect(ids(review.records)).toEqual(['old-review']);
    expect(review.rounds.map((r) => [r.id, r.gateCycle])).toEqual([['r1-final', 7]]);
    expect(ids(review.scope)).toEqual(['old-design', 'old-review']);
    expect(ids(tree.step(DESIGN, null, 'run-1').records)).toEqual(['old-design']);
    // A phase of that run, its row gone: the phase number comes from the run's own tree.
    expect(ids(tree.step(DEVELOP, 'phase-row-gone', 'run-1').records)).toEqual(['old-dev']);
    // The current run's step is today's, whether named or not — the same kept answer.
    expect(tree.step(FINAL_REVIEW, null, 'run-2')).toBe(tree.step(FINAL_REVIEW, null));
    expect(ids(tree.step(FINAL_REVIEW, null).records)).toEqual(ids(finalRounds.flat()));
    // A run the snapshot does not hold reads as the current run.
    expect(tree.step(DESIGN, null, 'run-9')).toBe(tree.step(DESIGN, null));
  });

  it('keeps one answer per step, scope and run', () => {
    const tree = runTreeReader(earlierOnly());
    expect(tree.step(DESIGN, null, 'run-1')).toBe(tree.step(DESIGN, null, 'run-1'));
    expect(tree.step(DESIGN, null, 'run-1')).not.toBe(tree.step(DESIGN, null));
  });
});

describe('runTreeReader — a round’s placement and cost', () => {
  it('copies source, redoRequestId and cost from the stored round', () => {
    const cost: CostRollup = rollupWithUsage({
      usd: 1.25,
      estimatedUsd: 0,
      records: 1,
      unpricedRecords: 0,
      unpricedKnownUsd: 0,
      // CR-17's additive fields ride through unchanged.
      unpricedKnownEstimatedUsd: 0,
      partialRecords: 0,
      tokens: { in: 4000, cached: 1000, out: 300 },
      unknownCachedSessions: 1,
    });
    const snap = twoRunSnapshot();
    const runs = (snap.runs ?? []).map((r) =>
      r.id === 'run-2'
        ? {
            ...r,
            steps: r.steps.map((s) =>
              s.stepKey === 's0'
                ? {
                    ...s,
                    rounds: [
                      round('r2-design', 1, [design], {
                        openedBy: 'redo',
                        redoRequestId: 'redo-1',
                        source: 'backfill',
                        cost,
                      }),
                    ],
                  }
                : s,
            ),
          }
        : r,
    );
    const [first] = runTreeReader({ ...snap, runs }).step(DESIGN, null).rounds;
    expect(first).toMatchObject({
      openedBy: 'redo',
      redoRequestId: 'redo-1',
      source: 'backfill',
      cost,
    });
  });

  it('a workflow-placed round says so; fallback and live-only rounds carry null', () => {
    const tree = runTreeReader(twoRunSnapshot());
    expect(tree.step(FINAL_REVIEW, null).rounds[0]).toMatchObject({
      source: 'workflow',
      redoRequestId: null,
      cost: { usd: 0 },
    });
    const fallback = runTreeReader(withoutRunTree(twoRunSnapshot())).step(FINAL_REVIEW, null);
    for (const r of fallback.rounds) {
      expect([r.source, r.redoRequestId, r.cost, r.openedBy]).toEqual([null, null, null, null]);
    }
    const snap = twoRunSnapshot();
    const live = {
      ...snap,
      crActivityRecords: [...snap.crActivityRecords, at('dev-f4', 'developer', 4)],
    };
    const fourth = runTreeReader(live).step(FINAL_REVIEW, null).rounds[3];
    expect(fourth).toMatchObject({ id: null, source: null, redoRequestId: null, cost: null });
  });
});

// A run whose final review's rounds each read the developer's newest fix, with a panel member's
// draft between, and a phase re-planned under the same number.
const minute = (n: number) => `2026-01-01T00:${String(n).padStart(2, '0')}:00Z`;
const timed = (id: string, activityType: string, n: number, over?: Partial<ActivityRecordRow>) =>
  record({ id, activityType, startedAt: minute(n), ...over });

const OLD = 'phase-old';
const NEW = 'phase-new';
const d1 = timed('d1', 'solution_architect', 1);
const f1 = [timed('dev-1', 'developer', 2), timed('rev-1', 'cr_reviewer', 3)];
const f2 = [
  timed('dev-2', 'developer', 4),
  timed('dev-m', 'developer', 5, { inputData: { panel: { role: 'member', key: 'm1' } } }),
  timed('rev-2', 'cr_reviewer', 6),
];
const devOld = timed('dev-old', 'developer', 7, { phaseId: OLD });
const devNew = timed('dev-new', 'developer', 8, { phaseId: NEW });
const lvNew = timed('lv-new', 'local_verification', 9, { phaseId: NEW });

function upstreamSnapshot(): CrSnapshot {
  const phaseRound = (id: string, phaseId: string, records: ActivityRecordRow[][]) =>
    round(id, 1, [], {
      phaseId,
      childSteps: records.map((rs, i) =>
        runStep(`p${String(i)}`, [round(`${id}-p${String(i)}`, 1, rs, { phaseId })]),
      ),
    });
  return snapshot({
    workflowDefinition: definition([DESIGN, IMPLEMENTATION, FINAL_REVIEW]),
    phaseWorkflowDefinition: definition([DEVELOP, CODE_REVIEW]),
    crActivityRecords: [d1, ...f1, ...f2],
    phases: [
      {
        phase: phase({ id: OLD, phaseNumber: 1, status: 'completed' }),
        activityRecords: [devOld],
      },
      { phase: phase({ id: NEW, phaseNumber: 1 }), activityRecords: [devNew, lvNew] },
    ],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s0', [round('r-d', 1, [d1])]),
          runStep(
            's1',
            [
              round('r-impl', 1, [], {
                childSteps: [
                  runStep(
                    'phase-1',
                    [
                      phaseRound('r-old', OLD, [[devOld]]),
                      phaseRound('r-new', NEW, [[devNew], [lvNew]]),
                    ],
                    { kind: 'phase', phaseNumber: 1 },
                  ),
                ],
              }),
            ],
            { kind: 'child_workflow' },
          ),
          runStep(
            's2',
            [
              round('r-f1', 1, f1, { gateCycle: 1 }),
              {
                ...round('r-f2', 2, [], { gateCycle: 2 }),
                records: f2.map((r) =>
                  ref(r, r.id === 'dev-m' ? { kind: 'panel_member', key: 'm1' } : undefined),
                ),
              },
            ],
            { kind: 'gate_cycle' },
          ),
        ],
        { current: true },
      ),
    ],
    currentRunId: 'run-1',
    unplaced: [],
  });
}

describe('runTreeReader — upstream as of a round', () => {
  it('each round reads the upstream output that came before it, not the newest', () => {
    const tree = runTreeReader(upstreamSnapshot());
    expect(tree.upstreamOf('developer', { phaseId: null, before: { recordId: 'rev-1' } })?.id).toBe(
      'dev-1',
    );
    // The panel member's draft came after dev-2 and before rev-2: it is no upstream.
    expect(tree.upstreamOf('developer', { phaseId: null, before: { recordId: 'rev-2' } })?.id).toBe(
      'dev-2',
    );
    expect(
      tree.upstreamOf('developer', { phaseId: null, before: { recordId: 'dev-1' } }),
    ).toBeUndefined();
    expect(tree.upstreamOf('developer', { phaseId: null })?.id).toBe('dev-2');
    // By a moment: the round's opening.
    expect(tree.upstreamOf('developer', { phaseId: null, before: { at: minute(4) } })?.id).toBe(
      'dev-1',
    );
    // A change-request upstream of a phase round: the CR's design, before the phase record.
    expect(
      tree.upstreamOf('solution_architect', { phaseId: null, before: { recordId: 'lv-new' } })?.id,
    ).toBe('d1');
  });

  it('a phase step’s upstream goes through the round’s phase, not its number', () => {
    const tree = runTreeReader(upstreamSnapshot());
    expect(tree.upstreamOf('developer', { phaseId: NEW, before: { recordId: 'lv-new' } })?.id).toBe(
      'dev-new',
    );
    expect(tree.upstreamOf('developer', { phaseId: OLD })?.id).toBe('dev-old');
    expect(tree.upstreamOf('local_verification', { phaseId: OLD })).toBeUndefined();
  });

  it('an earlier run’s upstream is read in that run', () => {
    const tree = runTreeReader(earlierOnly());
    expect(tree.upstreamOf('cr_reviewer', { phaseId: null, runId: 'run-1' })?.id).toBe(
      'old-review',
    );
    expect(tree.upstreamOf('cr_reviewer', { phaseId: null })?.id).toBe('rev-f3');
    expect(tree.upstreamOf('developer', { phaseId: 'phase-row-gone', runId: 'run-1' })?.id).toBe(
      'old-dev',
    );
  });
});

describe('runTreeReader — no tree to read: everything still answers', () => {
  it('a snapshot without runs: no runs, no run shown, rounds by gate cycle, upstream by scope order', () => {
    const tree = runTreeReader(withoutRunTree(upstreamSnapshot()));
    expect(tree.placed).toBe(false);
    expect(tree.runs()).toEqual([]);
    expect(tree.shownRun()).toBeNull();
    const review = tree.step(FINAL_REVIEW, null, 'run-1');
    expect(review.source).toBe('fallback');
    expect(review.rounds.map((r) => r.openedBy)).toEqual([null]);
    expect(tree.upstreamOf('developer', { phaseId: null, before: { recordId: 'rev-2' } })?.id).toBe(
      'dev-2',
    );
    expect(tree.upstreamOf('developer', { phaseId: null, before: { recordId: 'rev-1' } })?.id).toBe(
      'dev-1',
    );
    expect(tree.upstreamOf('developer', { phaseId: NEW })?.id).toBe('dev-new');
  });

  it('a record of the current run not placed yet: the fallback, no runs listed', () => {
    const snap = twoRunSnapshot({ unplaced: [{ ...ref(design, null), runId: 'run-2' }] });
    const tree = runTreeReader(snap);
    expect(tree.placed).toBe(false);
    expect(tree.runs()).toEqual([]);
    expect(tree.shownRun()).toBeNull();
    expect(tree.step(DESIGN, null, 'run-1').source).toBe('fallback');
  });
});
