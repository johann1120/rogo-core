// developmentDone — whether the change request is past development: the first
// phase's latest non-panel developer record is done by the derived step state
// (never the raw status), or that phase has committed.
import { describe, expect, it } from 'vitest';

import {
  panelMember,
  phase,
  record,
  snapshot,
  ticket,
} from '../../shared/lib/__fixtures__/snapshot';

import { developmentDone } from './developmentDone';
import type { ActivityRecordRow, InteractiveTicketRow, PhaseRow } from './snapshotTypes';

function developer(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({ id: 'dev-1', activityType: 'developer', phaseId: 'phase-1', ...over });
}

function withPhase(
  records: ActivityRecordRow[],
  over?: { phase?: Partial<PhaseRow>; openTickets?: InteractiveTicketRow[] },
) {
  return snapshot({
    phases: [
      {
        phase: phase({ id: 'phase-1', commitSha: null, ...over?.phase }),
        activityRecords: records,
      },
    ],
    openTickets: over?.openTickets ?? [],
  });
}

describe('developmentDone', () => {
  it('a developer record done before the phase commits is done', () => {
    expect(developmentDone(withPhase([developer({ status: 'success' })]))).toBe(true);
    expect(
      developmentDone(withPhase([developer({ status: 'success', deliveredSha: 'abc1234' })])),
    ).toBe(true);
  });

  it('a legacy `completed` record is done', () => {
    expect(developmentDone(withPhase([developer({ status: 'completed' })]))).toBe(true);
  });

  it('delivered but invalid is not done, whatever the status says', () => {
    const invalid = developer({
      status: 'success',
      outputData: { deliverable: { state: 'invalid', reasons: ['tests fail'] } },
    });
    expect(developmentDone(withPhase([invalid]))).toBe(false);
  });

  it('a failed developer run is not done', () => {
    expect(
      developmentDone(withPhase([developer({ status: 'failed', errorMessage: 'boom' })])),
    ).toBe(false);
  });

  it('an open developer ticket for that phase is not done', () => {
    const open = ticket({ activityType: 'developer', phaseId: 'phase-1' });
    expect(
      developmentDone(withPhase([developer({ status: 'success' })], { openTickets: [open] })),
    ).toBe(false);
  });

  it('a ticket for another step or another phase does not hold it back', () => {
    const others = [
      ticket({ id: 't-a', activityType: 'code_review', phaseId: 'phase-1' }),
      ticket({ id: 't-b', activityType: 'developer', phaseId: 'phase-2' }),
    ];
    expect(
      developmentDone(withPhase([developer({ status: 'success' })], { openTickets: others })),
    ).toBe(true);
  });

  it('a redo — a later developer record running after a done one — is not done until it commits', () => {
    const records = [
      developer({ id: 'dev-1', status: 'success' }),
      developer({ id: 'dev-2', status: 'in_progress', attemptNumber: 2, completedAt: null }),
    ];
    expect(developmentDone(withPhase(records))).toBe(false);
    expect(developmentDone(withPhase(records, { phase: { commitSha: 'c0ffee1' } }))).toBe(true);
  });

  it('reads the developer step only, and leaves panel members out', () => {
    const records = [
      developer({ id: 'dev-1', status: 'success' }),
      record({ id: 'rev-1', activityType: 'code_review', phaseId: 'phase-1', status: 'failed' }),
      panelMember('m1', 1, { activityType: 'developer', phaseId: 'phase-1', status: 'failed' }),
    ];
    expect(developmentDone(withPhase(records))).toBe(true);
  });

  it('no phases: not done', () => {
    expect(developmentDone(snapshot({ phases: [] }))).toBe(false);
  });

  it('a committed phase with no records is done', () => {
    expect(developmentDone(withPhase([], { phase: { commitSha: 'c0ffee1' } }))).toBe(true);
  });

  it('no developer record and no commit: not done', () => {
    expect(developmentDone(withPhase([]))).toBe(false);
  });

  it('reads the FIRST phase by phaseNumber, not the first listed', () => {
    const done = {
      phase: phase({ id: 'phase-1', phaseNumber: 1, commitSha: 'c1' }),
      activityRecords: [],
    };
    const notYet = {
      phase: phase({ id: 'phase-2', phaseNumber: 2, commitSha: null, status: 'pending' }),
      activityRecords: [],
    };
    expect(developmentDone(snapshot({ phases: [notYet, done] }))).toBe(true);

    const firstNotYet = {
      phase: phase({ id: 'phase-1', phaseNumber: 1, commitSha: null, status: 'in_progress' }),
      activityRecords: [developer({ status: 'in_progress', completedAt: null })],
    };
    const laterDone = {
      phase: phase({ id: 'phase-2', phaseNumber: 2, commitSha: 'c2' }),
      activityRecords: [],
    };
    expect(developmentDone(snapshot({ phases: [laterDone, firstNotYet] }))).toBe(false);
  });
});
