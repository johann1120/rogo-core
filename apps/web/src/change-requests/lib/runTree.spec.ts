// The records of a workflow step in the current run (_plans/activity-data-model.md 5.3): read from
// the run tree by workflow step, never by activity type — and today's answer where there is no
// tree to read.

import { describe, expect, it } from 'vitest';

import { ref } from '@/shared/lib/__fixtures__/runTree';
import { childStep, record } from '@/shared/lib/__fixtures__/snapshot';

import {
  at,
  CODE_REVIEW,
  DESIGN,
  DEVELOP,
  design,
  FINAL_REVIEW,
  finalRounds,
  IMPLEMENTATION,
  P1,
  P2,
  twoRunSnapshot,
  withoutRunTree,
} from '../components/cr-detail/__fixtures__/finalReviewRuns';
import { latestRecordFor } from '../components/WorkflowGraph/stepMeta';
import { cycleOf } from './recordCycle';
import { runTreeReader } from './runTree';
import type { ActivityRecordRow } from './snapshotTypes';

const ids = (records: readonly ActivityRecordRow[]) => records.map((r) => r.id);

describe('runTreeReader — a workflow step in the current run', () => {
  it('shows the final review as ONE step, its seats per round across three rounds', () => {
    const tree = runTreeReader(twoRunSnapshot());
    expect(tree.placed).toBe(true);
    const review = tree.step(FINAL_REVIEW, null);
    expect(review.source).toBe('run_tree');
    expect(review.rounds.map((r) => [r.number, r.gateCycle])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(review.rounds.map((r) => r.records.map((s) => s.record.activityType))).toEqual([
      ['local_verification', 'cr_reviewer'],
      ['developer', 'local_verification', 'cr_reviewer'],
      ['developer', 'local_verification', 'cr_reviewer'],
    ]);
    expect(review.rounds[1]?.records.map((s) => s.seat)).toEqual([
      { kind: 'single', key: 'main' },
      { kind: 'single', key: 'main' },
      { kind: 'single', key: 'main' },
    ]);
    // The seats' latest records are the third round's.
    expect(latestRecordFor('developer', review)?.id).toBe('dev-f3');
    expect(latestRecordFor('cr_reviewer', review)?.id).toBe('rev-f3');
  });

  it('a developer in phase 1, in phase 2 and as the final review’s fixer are three steps', () => {
    const tree = runTreeReader(twoRunSnapshot());
    expect(ids(tree.step(DEVELOP, P1).records)).toEqual(['dev-p1']);
    expect(ids(tree.step(DEVELOP, P2).records)).toEqual(['dev-p2']);
    expect(latestRecordFor('developer', tree.step(FINAL_REVIEW, null))?.id).toBe('dev-f3');
    // The phase's code review holds its own check, not the final review's.
    expect(ids(tree.step(CODE_REVIEW, P1).records)).toEqual(['lv-p1']);
    // The implementation step holds its phases, no record of its own.
    expect(tree.step(IMPLEMENTATION, null).records).toEqual([]);
  });

  it('a two-run snapshot shows only the current run', () => {
    const tree = runTreeReader(twoRunSnapshot());
    expect(ids(tree.step(DESIGN, null).records)).toEqual(['design']);
    expect(ids(tree.step(FINAL_REVIEW, null).records)).not.toContain('old-review');
    expect(ids(tree.currentRunRecords(null))).not.toContain('old-design');
    expect(ids(tree.currentRunRecords(null))).not.toContain('old-review');
    expect(ids(tree.currentRunRecords())).toEqual([
      'design',
      ...ids(finalRounds.flat()),
      'dev-p1',
      'lv-p1',
      'dev-p2',
    ]);
  });

  it('the gate cycle of a placed record is its round’s, not what the record was told', () => {
    const review = runTreeReader(
      twoRunSnapshot({
        crActivityRecords: [design, ...finalRounds.flat().map((r) => ({ ...r, inputData: null }))],
      }),
    ).step(FINAL_REVIEW, null);
    const third = review.records.find((r) => r.id === 'rev-f3');
    if (third === undefined) throw new Error('no third review');
    expect(cycleOf(third)).toBeNull();
    expect(cycleOf(third, review)).toBe(3);
  });

  it('a record the live feed added since the snapshot joins the step the projection runs', () => {
    const fix = at('dev-f4', 'developer', 4);
    const snap = twoRunSnapshot();
    const live = { ...snap, crActivityRecords: [...snap.crActivityRecords, fix] };
    live.projection.state.position = {
      ...live.projection.state.position,
      crStepKey: 'cr/s2',
      phaseId: null,
      phaseStepKey: null,
    };
    const review = runTreeReader(live).step(FINAL_REVIEW, null);
    expect(review.rounds).toHaveLength(4);
    expect(review.rounds[3]).toMatchObject({ id: null, number: 4, gateCycle: 4 });
    expect(latestRecordFor('developer', review)?.id).toBe('dev-f4');
    expect(
      runTreeReader(live)
        .step(DESIGN, null)
        .records.map((r) => r.id),
    ).toEqual(['design']);
  });
});

describe('runTreeReader — no tree to read: today’s answer', () => {
  it('a snapshot from an api with no runs reads each step’s scope by type, as before', () => {
    const snap = withoutRunTree(twoRunSnapshot());
    const tree = runTreeReader(snap);
    expect(tree.placed).toBe(false);
    const review = tree.step(FINAL_REVIEW, null);
    expect(review.source).toBe('fallback');
    expect(review.records).toEqual(snap.crActivityRecords);
    // Today's pick: the latest of the type in the scope, the earlier run's included.
    expect(latestRecordFor('cr_reviewer', review)?.id).toBe(
      latestRecordFor('cr_reviewer', snap.crActivityRecords)?.id,
    );
    expect(latestRecordFor('solution_architect', tree.step(DESIGN, null))?.id).toBe('design');
    expect(ids(tree.step(DEVELOP, P1).records)).toEqual(['dev-p1', 'lv-p1']);
    // Rounds grouped by the told gate cycle over the step's own types.
    expect(review.rounds.map((r) => r.gateCycle)).toEqual([7, 1, 2, 3]);
    expect(tree.currentRunRecords(null)).toEqual(snap.crActivityRecords);
  });

  it('a record of the current run no round holds sends the snapshot back to today’s answer', () => {
    const snap = twoRunSnapshot({ unplaced: [{ ...ref(design, null), runId: 'run-2' }] });
    const tree = runTreeReader(snap);
    expect(tree.placed).toBe(false);
    expect(tree.step(DESIGN, null).records).toEqual(snap.crActivityRecords);
  });

  it('a stranded reset’s draft (runs, none current): no run’s record answers; the intake does', () => {
    const intake = record({ id: 'intake', activityType: 'request_intake' });
    const snap = twoRunSnapshot({
      currentRunId: null,
      unplaced: [{ ...ref(intake, null), runId: null }],
    });
    const tree = runTreeReader({
      ...snap,
      crActivityRecords: [intake, ...snap.crActivityRecords],
    });
    expect(tree.placed).toBe(false);
    expect(ids(tree.currentRunRecords(null))).toEqual(['intake']);
    expect(ids(tree.currentRunRecords())).toEqual(['intake']);
    expect(tree.currentRunRecords(P1)).toEqual([]);
    expect(tree.step(FINAL_REVIEW, null).records.map((r) => r.id)).toEqual(['intake']);
    expect(latestRecordFor('cr_reviewer', tree.step(FINAL_REVIEW, null))).toBeUndefined();
    expect(latestRecordFor('solution_architect', tree.step(DESIGN, null))).toBeUndefined();
    expect(tree.step(DEVELOP, P1).records).toEqual([]);
  });

  it('the intake, outside every run, keeps its unplaced record and reads its scope', () => {
    const intake = record({ id: 'intake', activityType: 'request_intake' });
    const snap = twoRunSnapshot({ unplaced: [{ ...ref(intake, null), runId: null }] });
    const tree = runTreeReader({
      ...snap,
      crActivityRecords: [intake, ...snap.crActivityRecords],
    });
    expect(tree.placed).toBe(true);
    const intakeStep = childStep({ id: 'si', config: { workflowKind: 'request_intake' } });
    expect(latestRecordFor('request_intake', tree.step(intakeStep, null))?.id).toBe('intake');
    expect(ids(tree.currentRunRecords(null))).toContain('intake');
  });
});
