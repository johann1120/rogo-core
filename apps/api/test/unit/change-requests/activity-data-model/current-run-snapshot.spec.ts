// `cr:test` and `cr:drive` read the snapshot over HTTP (readers.md §9): its flat lists carry every
// run's records, and every question they ask of them — the progress lines, the closer, the asserts
// on the PR — is the current run's (_plans/activity-data-model.md 5.1). `currentRunSnapshot` cuts
// the snapshot to that run; a change request that never had a run (or an api that serves no run
// history) keeps every record, and one whose runs are all over keeps only the unplaced.

import { describe, expect, it } from 'vitest';

import { currentRunSnapshot } from '../../../../scripts/current-run-snapshot.js';

interface Lite {
  id: string;
  activityType: string;
  status: string;
  runId?: string | null;
}

const rec = (
  id: string,
  activityType: string,
  runId?: string | null,
  status = 'success',
): Lite => ({
  id,
  activityType,
  status,
  ...(runId !== undefined && { runId }),
});

function snapshotOf(currentRunId: string | null | undefined) {
  return {
    changeRequest: { id: 'cr-1', status: 'completed' },
    ...(currentRunId !== undefined && { currentRunId }),
    crActivityRecords: [
      rec('intake', 'request_intake', null),
      rec('closer-2', 'cr_closer', 'run-2', 'failed'),
      // Run 1's closer, filed after run 2's in this fixture: `findLast` would take it.
      rec('closer-1', 'cr_closer', 'run-1'),
      rec('legacy', 'design_triage'),
    ],
    openTickets: [],
    phases: [
      {
        phase: { id: 'p1', phaseNumber: 1 },
        activityRecords: [rec('dev-1', 'developer', 'run-1'), rec('dev-2', 'developer', 'run-2')],
      },
    ],
  };
}

describe('currentRunSnapshot — a harness reads the current run', () => {
  it('two runs: the old run’s records never answer; the intake and a legacy record stay', () => {
    const snap = currentRunSnapshot(snapshotOf('run-2'));

    expect(snap.crActivityRecords.map((r) => r.id)).toEqual(['intake', 'closer-2', 'legacy']);
    expect(snap.phases[0]?.activityRecords.map((r) => r.id)).toEqual(['dev-2']);
    // drive-cr's closer and cr-test's asserts: the current run's, even though it failed.
    expect(snap.crActivityRecords.findLast((r) => r.activityType === 'cr_closer')?.id).toBe(
      'closer-2',
    );
    // Everything else rides along unchanged.
    expect(snap.changeRequest).toEqual({ id: 'cr-1', status: 'completed' });
  });

  it('a stranded reset’s draft (runs, none current): no run answers; the unplaced stay', () => {
    const snap = currentRunSnapshot({
      ...snapshotOf(null),
      runs: [{ id: 'run-1' }, { id: 'run-2' }],
    });
    expect(snap.crActivityRecords.map((r) => r.id)).toEqual(['intake', 'legacy']);
    expect(snap.phases[0]?.activityRecords).toEqual([]);
    expect(snap.crActivityRecords.findLast((r) => r.activityType === 'cr_closer')).toBeUndefined();
  });

  it('never a run, or an api that serves none: every record, as before run history', () => {
    for (const currentRunId of [null, undefined]) {
      const before = snapshotOf(currentRunId);
      const snap = currentRunSnapshot(before);
      expect(snap).toBe(before);
      expect(snap.crActivityRecords).toHaveLength(4);
    }
  });

  it('a snapshot without phases keeps none', () => {
    const full = snapshotOf('run-2');
    const snap = currentRunSnapshot({
      currentRunId: 'run-2',
      crActivityRecords: full.crActivityRecords,
    });
    expect(snap).not.toHaveProperty('phases');
    expect(snap.crActivityRecords.map((r) => r.id)).toEqual(['intake', 'closer-2', 'legacy']);
  });
});
