// The panel record helpers (review-panels 5.1): which records are members, the step records
// every per-step pick reads, and the stand-in that carries a panel's state until its
// consolidator's record exists.

import { describe, expect, it } from 'vitest';

import { panelConsolidator, panelMember, record } from '../../shared/lib/__fixtures__/snapshot';
import {
  consolidatorPendingNote,
  isPanelMember,
  isPanelStandIn,
  latestPanelRun,
  panelMemberRecord,
  panelMemberSelection,
  panelOf,
  panelRunFor,
  panelShapeLabel,
  panelStandIn,
  runVerdictOf,
  stepRecords,
  withoutPanelMembers,
} from './panel';
import type { ActivityRecordRow } from './snapshotTypes';

const running = { status: 'in_progress', completedAt: null } as const;

describe('isPanelMember', () => {
  it('is NULL-safe: no inputData, no panel key, or a panel naming no member is not a member', () => {
    expect(isPanelMember(null)).toBe(false);
    expect(isPanelMember(record({ inputData: null }))).toBe(false);
    expect(isPanelMember(record({ inputData: { parameters: { cycle: 1 } } }))).toBe(false);
    expect(isPanelMember(record({ inputData: { panel: null } }))).toBe(false);
    expect(isPanelMember(record({ inputData: { panel: 'member' } }))).toBe(false);
    expect(isPanelMember(record({ inputData: { panel: [] } }))).toBe(false);
    expect(isPanelMember(panelConsolidator([], 1))).toBe(false);
  });

  it('is a member on the role alone, as the live reducer stores it', () => {
    expect(isPanelMember(panelMember('m1', 1))).toBe(true);
    expect(isPanelMember(record({ inputData: { panel: { role: 'member' } } }))).toBe(true);
  });

  it('a filter on it never drops a single agent’s record', () => {
    const single = record({ id: 'single' });
    expect(withoutPanelMembers([single, panelMember('m1', 1)])).toEqual([single]);
  });
});

describe('panelOf', () => {
  it('parses a member and a consolidator, and is null for anything else', () => {
    expect(panelOf(panelMember('m2', 1))).toEqual({ role: 'member', key: 'm2' });
    const m1 = panelMember('m1', 1);
    expect(panelOf(panelConsolidator([m1], 1))).toMatchObject({
      role: 'consolidator',
      keys: ['m1'],
      memberRecordIds: [m1.id],
    });
    expect(panelOf(record())).toBeNull();
    expect(panelOf(record({ inputData: { panel: { role: 'member' } } }))).toBeNull();
  });
});

describe('stepRecords', () => {
  it('returns a list with no member as it is', () => {
    const rows = [record({ id: 'a' }), record({ id: 'b' })];
    expect(stepRecords(rows)).toEqual(rows);
  });

  it('leaves out the members a consolidator merged', () => {
    const m1 = panelMember('m1', 1);
    const m2 = panelMember('m2', 1);
    const consolidator = panelConsolidator([m1, m2], 1);
    expect(stepRecords([m1, m2, consolidator])).toEqual([consolidator]);
  });

  it('puts one running stand-in in place of a panel whose members still run', () => {
    const m1 = panelMember('m1', 2, running);
    const m2 = panelMember('m2', 2, { status: 'success' });
    const out = stepRecords([m1, m2]);
    expect(out).toHaveLength(1);
    const [standIn] = out as [ActivityRecordRow];
    expect(isPanelStandIn(standIn)).toBe(true);
    expect(isPanelMember(standIn)).toBe(false);
    expect(standIn.status).toBe('in_progress');
    expect(standIn.outputData).toBeNull();
    // Its round, so per-cycle readers place it.
    expect(standIn.inputData?.['parameters']).toEqual({ cycle: 2 });
    expect(standIn.activityType).toBe('design_review');
  });

  it('reads a failed member as the step failed, naming the member, while another still runs', () => {
    const m1 = panelMember('m1', 1, running);
    const m2 = panelMember('m2', 1, { status: 'failed', errorMessage: 'no submit' });
    const [standIn] = stepRecords([m1, m2]) as [ActivityRecordRow];
    expect(standIn.status).toBe('failed');
    expect(standIn.errorMessage).toBe('Panel member m2 failed: no submit');
  });

  it('reads every member delivered with no consolidator yet as still running', () => {
    const [standIn] = stepRecords([panelMember('m1', 1), panelMember('m2', 1)]) as [
      ActivityRecordRow,
    ];
    expect(standIn.status).toBe('in_progress');
    expect(standIn.completedAt).toBeNull();
  });

  it('a resumed panel: the new runs replace the failed ones, then the consolidator speaks', () => {
    const failed = panelMember('m1', 1, { id: 'm1-a', status: 'failed' });
    const cancelled = panelMember('m2', 1, { id: 'm2-a', status: 'cancelled' });
    const m1 = panelMember('m1', 1, { id: 'm1-b', ...running });
    const m2 = panelMember('m2', 1, { id: 'm2-b', ...running });
    const [resumed] = stepRecords([failed, cancelled, m1, m2]) as [ActivityRecordRow];
    expect(resumed.status).toBe('in_progress');

    const consolidator = panelConsolidator([m1, m2], 1, running);
    expect(stepRecords([failed, cancelled, m1, m2, consolidator])).toEqual([consolidator]);
  });

  it('a newer round’s members stand in for it; the older round keeps its consolidator', () => {
    const c1 = panelConsolidator([panelMember('m1', 1), panelMember('m2', 1)], 1);
    const rows = [
      panelMember('m1', 1),
      panelMember('m2', 1),
      c1,
      panelMember('m1', 2, running),
      panelMember('m2', 2, running),
    ];
    const out = stepRecords(rows);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(c1);
    expect(isPanelStandIn(out[1] ?? null)).toBe(true);
  });

  it('is idempotent', () => {
    const rows = [panelMember('m1', 1, running), panelMember('m2', 1)];
    expect(stepRecords(stepRecords(rows))).toEqual(stepRecords(rows));
  });
});

describe('panelStandIn', () => {
  it('is the stand-in for a type and cycle, or null once the consolidator exists', () => {
    const m1 = panelMember('m1', 1, running);
    expect(panelStandIn([m1], 'design_review', 1)?.status).toBe('in_progress');
    expect(panelStandIn([m1], 'design_review', 2)).toBeNull();
    const done = panelMember('m1', 1);
    expect(panelStandIn([done, panelConsolidator([done], 1)], 'design_review', 1)).toBeNull();
  });
});

describe('panelRunFor', () => {
  it('a consolidator: its members by key, and its disposition', () => {
    const m2 = panelMember('m2', 1);
    const m1 = panelMember('m1', 1);
    const consolidator = panelConsolidator([m1, m2], 1, {
      outputData: {
        panel: {
          role: 'consolidator',
          disposition: [
            { member: 'm1', itemId: 'c1', outcome: 'kept', into: 'c1' },
            { member: 'm2', outcome: 'dropped', reason: 'its concern is met' },
            { member: 'm2', outcome: 'thrown away' },
          ],
        },
      },
    });
    const run = panelRunFor(consolidator, [m2, m1, consolidator]);
    expect(run?.consolidator).toBe(consolidator);
    expect(run?.members.map((m) => m.id)).toEqual([m1.id, m2.id]);
    // The entry that does not read is left out.
    expect(run?.disposition).toHaveLength(2);
    expect(run?.overruledDisputes).toEqual([]);
  });

  it("a consolidator's overruled disputes apart from its item entries", () => {
    const m1 = panelMember('m1', 1);
    const overruled = {
      kind: 'attestation',
      member: 'm1',
      producer: 'solution_architect',
      obligationId: 'check.side-effects#2',
      reason: 'the send is keyed',
    };
    const consolidator = panelConsolidator([m1], 1, {
      outputData: {
        panel: {
          role: 'consolidator',
          disposition: [{ member: 'm1', itemId: 'c1', outcome: 'kept', into: 'c1' }, overruled],
        },
      },
    });
    const run = panelRunFor(consolidator, [m1, consolidator]);
    expect(run?.disposition).toEqual([{ member: 'm1', itemId: 'c1', outcome: 'kept', into: 'c1' }]);
    expect(run?.overruledDisputes).toEqual([overruled]);
  });

  it('a stand-in: the members it was built from, no consolidator', () => {
    const m1 = panelMember('m1', 1, running);
    const m2 = panelMember('m2', 1, { status: 'failed' });
    const [standIn] = stepRecords([m1, m2]) as [ActivityRecordRow];
    const run = panelRunFor(standIn, [m1, m2]);
    expect(run?.consolidator).toBeNull();
    expect(run?.members).toEqual([m1, m2]);
  });

  it('a single agent’s record is no panel', () => {
    expect(panelRunFor(record(), [record()])).toBeNull();
    expect(panelRunFor(null, [])).toBeNull();
  });
});

// in-session-doer-validation 11.2 — the helpers behind a panel's members in the graph and the
// rail, and the member selection key.
describe('latestPanelRun', () => {
  it("is the panel behind the step's latest step record: the consolidator's, members by key", () => {
    const m2 = panelMember('m2', 1);
    const m1 = panelMember('m1', 1);
    const consolidator = panelConsolidator([m1, m2], 1);
    const run = latestPanelRun('design_review', [m2, m1, consolidator]);
    expect(run?.consolidator).toBe(consolidator);
    expect(run?.members.map((m) => m.id)).toEqual([m1.id, m2.id]);
  });

  it("is the stand-in's members while no consolidator has run", () => {
    const run = latestPanelRun('design_review', [panelMember('m1', 2, running)]);
    expect(run?.consolidator).toBeNull();
    expect(run?.members).toHaveLength(1);
  });

  it('is null for a single agent’s step, another type, or no type', () => {
    expect(latestPanelRun('design_review', [record({ activityType: 'design_review' })])).toBeNull();
    expect(latestPanelRun('security', [panelMember('m1', 1)])).toBeNull();
    expect(latestPanelRun(null, [panelMember('m1', 1)])).toBeNull();
  });
});

describe('panelMemberRecord', () => {
  const m1 = panelMember('m1', 1, { phaseId: 'p1' });
  const consolidator = panelConsolidator([m1], 1, { phaseId: 'p1' });

  it('finds the member a selection names', () => {
    expect(panelMemberRecord([m1, consolidator], panelMemberSelection(m1))).toBe(m1);
    expect(panelMemberSelection(m1)).toEqual({
      activityType: 'design_review',
      phaseId: 'p1',
      memberRecordId: m1.id,
    });
  });

  it('is null for a record that is no member, or of another step or phase', () => {
    const records = [m1, consolidator];
    const at = { activityType: 'design_review', phaseId: 'p1' };
    expect(panelMemberRecord(records, { ...at, memberRecordId: consolidator.id })).toBeNull();
    expect(panelMemberRecord(records, { ...at, memberRecordId: 'gone' })).toBeNull();
    const other = { ...panelMemberSelection(m1), phaseId: 'p2' };
    expect(panelMemberRecord(records, other)).toBeNull();
    expect(
      panelMemberRecord(records, { ...panelMemberSelection(m1), activityType: 'security' }),
    ).toBeNull();
  });
});

describe('runVerdictOf', () => {
  it("reads the contract's verdict, then its decision, then the hoisted decision", () => {
    expect(runVerdictOf(record({ outputData: { payload: { verdict: 'revise' } } }))).toBe('revise');
    expect(runVerdictOf(record({ outputData: { submitted: { verdict: 'approve' } } }))).toBe(
      'approve',
    );
    expect(runVerdictOf(record({ outputData: { payload: { decision: 'hold' } } }))).toBe('hold');
    expect(runVerdictOf(record({ outputData: { decision: 'approved' } }))).toBe('approved');
    expect(runVerdictOf(record({ outputData: null }))).toBeNull();
    expect(runVerdictOf(record({ outputData: { payload: { verdict: '' } } }))).toBeNull();
  });
});

describe('panelShapeLabel and consolidatorPendingNote', () => {
  it('counts the members and the one consolidator, run or not', () => {
    const m1 = panelMember('m1', 1);
    const m2 = panelMember('m2', 1);
    const delivered = latestPanelRun('design_review', [m1, m2, panelConsolidator([m1, m2], 1)]);
    const waiting = latestPanelRun('design_review', [panelMember('m1', 1, running)]);
    expect(delivered === null ? null : panelShapeLabel(delivered)).toBe('2 + 1');
    expect(waiting === null ? null : panelShapeLabel(waiting)).toBe('1 + 1');
    expect(delivered === null ? 'none' : consolidatorPendingNote(delivered)).toBeNull();
    expect(waiting === null ? null : consolidatorPendingNote(waiting)).toBe(
      'runs once every member has delivered',
    );
  });

  it('says the consolidator did not run when a member did not deliver', () => {
    for (const status of ['failed', 'blocked'] as const) {
      const run = latestPanelRun('design_review', [
        panelMember('m1', 1, { status }),
        panelMember('m2', 1),
      ]);
      expect(run === null ? null : consolidatorPendingNote(run)).toBe(
        'did not run: a member did not deliver',
      );
    }
  });
});
