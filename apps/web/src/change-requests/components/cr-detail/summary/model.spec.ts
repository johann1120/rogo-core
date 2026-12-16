// The step a Summary shows, read through the run tree (_plans/activity-view-rework/
// implementation-plan.md 1.2–1.3): the run that shipped across two runs, a step's rounds in order,
// and upstream as of the round shown — a later round of the upstream step is not what an earlier
// round read.

import { describe, expect, it } from 'vitest';

import { round, runStep } from '@/shared/lib/__fixtures__/runTree';
import { record, ticket } from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import {
  CODE_REVIEW,
  DESIGN_REVIEW,
  designGateRuns,
  firstDesign,
  fix,
  PHASE,
  revisedDesign,
} from '../__fixtures__/designGateRuns';
import { FINAL_REVIEW, twoRunSnapshot, withoutRunTree } from '../__fixtures__/finalReviewRuns';
import { REVIEW, redone, twoRounds } from '../__fixtures__/stepCardRounds';
import { contextOf, everyActivity } from './__fixtures__/everyActivity';
import { digestOf } from './digest';
import { type StepContext, stepViewOf, upstream } from './model';

const ids = (records: readonly ActivityRecordRow[]) => records.map((r) => r.id);

const closer = (id: string) =>
  record({
    id,
    activityType: 'cr_closer',
    status: 'success',
    outputData: { prUrl: 'https://github.com/o/r/pull/7' },
  });

// The two-run change request with a closer placed in one run.
function shippedIn(runId: 'run-1' | 'run-2'): CrSnapshot {
  const snap = twoRunSnapshot({
    openTickets: [ticket({ activityType: 'cr_reviewer', activityRole: 'reviewer', kind: 'human' })],
  });
  const close = closer(`close-${runId}`);
  const runs = (snap.runs ?? []).map((r) =>
    r.id === runId
      ? { ...r, steps: [...r.steps, runStep('s3', [round(`close-${r.id}`, 1, [close])])] }
      : r,
  );
  return { ...snap, runs, crActivityRecords: [...snap.crActivityRecords, close] };
}

// A producer's ledger of n points to check, as the obligation step stamps it.
const ledger = (n: number) => ({
  obligationLedger: {
    digest: '0123456789abcdef',
    obligations: Array.from({ length: n }, (_, i) => ({
      id: `rule.points#${String(i + 1)}`,
      documentId: 'rule.points',
      n: i + 1,
      text: `Point ${String(i)}.`,
      title: `Point ${String(i)}`,
      level: 'must',
      evidence: 'none',
      digest: '01234567',
    })),
  },
});

const finalReview = { step: FINAL_REVIEW, activityType: 'cr_reviewer', phaseId: null };

describe('stepViewOf — the run shown', () => {
  it('the run that shipped is shown, even when a later run is current; it waits on no one', () => {
    const view = stepViewOf(shippedIn('run-1'), finalReview);
    expect(view.runId).toBe('run-1');
    expect(view.rounds.map((r) => r.id)).toEqual(['r1-final']);
    expect(ids(view.records)).toEqual(['old-review']);
    // The open ticket is the current run's, not the shown run's.
    expect(view.ticket).toBeNull();
  });

  it('shipped on the current run: that run, its rounds in order, and its open ticket', () => {
    const view = stepViewOf(shippedIn('run-2'), finalReview);
    expect(view.runId).toBe('run-2');
    expect(view.rounds.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(view.rounds.map((r) => r.id)).toEqual(['r2-final-1', 'r2-final-2', 'r2-final-3']);
    expect(ids(view.records)).toEqual(['rev-f1', 'rev-f2', 'rev-f3']);
    expect(view.ticket).not.toBeNull();
  });

  it('nothing shipped: the current run', () => {
    const view = stepViewOf(twoRunSnapshot(), finalReview);
    expect(view.runId).toBe('run-2');
    expect(ids(view.records)).toEqual(['rev-f1', 'rev-f2', 'rev-f3']);
  });

  it('without a run tree: no run, the scope’s records of the type, rounds by gate cycle', () => {
    const view = stepViewOf(withoutRunTree(twoRunSnapshot()), finalReview);
    expect(view.runId).toBeNull();
    expect(ids(view.records)).toEqual(['old-review', 'rev-f1', 'rev-f2', 'rev-f3']);
    expect(view.rounds.every((r) => r.openedBy === null)).toBe(true);
  });

  it('rounds keep their stored order: a redo’s round back at gate cycle 1 comes last', () => {
    const view = stepViewOf(redone(), {
      step: DESIGN_REVIEW,
      activityType: REVIEW,
      phaseId: null,
    });
    expect(view.rounds.map((r) => [r.number, r.gateCycle, r.openedBy])).toEqual([
      [1, 1, 'first'],
      [2, 2, 'send_back'],
      [3, 1, 'redo'],
    ]);
    expect(ids(view.records)).toEqual(['dr-1', 'dr-2', 'dr-3']);
    expect(view.state.kind).toBe('done');
    expect(view.label).toBe('Design Review');
  });

  it('a gate’s seat shows only its own type, the rounds every seat', () => {
    const view = stepViewOf(designGateRuns(), {
      step: CODE_REVIEW,
      activityType: 'code_review_l2',
      phaseId: PHASE,
    });
    expect(view.phaseNumber).toBe(1);
    expect(ids(view.records)).toEqual(['cr-1', 'cr-2']);
    expect(view.rounds.map((r) => r.records.map((s) => s.record.id))).toEqual([
      ['lv-1', 'cr-1'],
      ['dev-2', 'lv-2', 'cr-2'],
    ]);
  });
});

describe('upstream — as of the round shown', () => {
  const snap = designGateRuns();
  const review = stepViewOf(snap, { step: DESIGN_REVIEW, activityType: REVIEW, phaseId: null });
  const code = stepViewOf(snap, {
    step: CODE_REVIEW,
    activityType: 'code_review_l2',
    phaseId: PHASE,
  });
  const at = (step: typeof review, id: string | null): StepContext => ({
    snapshot: snap,
    step,
    record: id === null ? null : (step.records.find((r) => r.id === id) ?? null),
  });

  it('round 1 read the first design; round 2 read the revised one', () => {
    expect(upstream(at(review, 'dr-1'), 'solution_architect')?.id).toBe(firstDesign.id);
    expect(upstream(at(review, 'dr-2'), 'solution_architect')?.id).toBe(revisedDesign.id);
  });

  it('before the step ran: the newest', () => {
    expect(upstream(at(review, null), 'solution_architect')?.id).toBe(revisedDesign.id);
  });

  it('a phase step reads its phase: round 1 the first build, round 2 the fix', () => {
    expect(upstream(at(code, 'cr-1'), 'developer')?.id).toBe('dev-1');
    expect(upstream(at(code, 'cr-2'), 'developer')?.id).toBe(fix.id);
  });

  it('a phase step falls back to the change request’s scope, cut at the moment it ran', () => {
    const every = everyActivity();
    const dev = contextOf(every, 'developer');
    expect(upstream(dev, 'release_planner')?.id).toBe('planner');
    expect(upstream(dev, 'release_planner', 'cr')?.id).toBe('planner');
    // The preview ran after the developer: not upstream of it.
    expect(upstream(dev, 'preview_deploy')).toBeNull();
  });

  it('the digest of each round reads its own upstream: different obligations per round', () => {
    const withLedgers: CrSnapshot = {
      ...snap,
      crActivityRecords: snap.crActivityRecords.map((r) => {
        if (r.id === firstDesign.id) return { ...r, outputData: ledger(1) };
        if (r.id === revisedDesign.id) return { ...r, outputData: ledger(3) };
        return { ...r, outputData: { decision: 'approved' } };
      }),
    };
    const step = stepViewOf(withLedgers, {
      step: DESIGN_REVIEW,
      activityType: REVIEW,
      phaseId: null,
    });
    const digestAt = (id: string) =>
      digestOf({
        snapshot: withLedgers,
        step,
        record: step.records.find((r) => r.id === id) ?? null,
      });
    expect(digestAt('dr-1').expected).toHaveLength(1);
    expect(digestAt('dr-2').expected).toHaveLength(3);
  });

  it('two rounds of the same review read the same design when it was not revised', () => {
    const plain = twoRounds();
    const view = stepViewOf(plain, { step: DESIGN_REVIEW, activityType: REVIEW, phaseId: null });
    const read = view.records.map(
      (r) => upstream({ snapshot: plain, step: view, record: r }, 'solution_architect')?.id,
    );
    expect(read).toEqual(['arch-1', 'arch-1']);
  });
});
