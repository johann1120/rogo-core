// The run-history CONTRACT (_plans/activity-data-model.md 1.4): `IRecordPlacement` writes runs,
// steps and rounds and `IRunHistory` reads them back, on the same store.
//
// - `openRun` is idempotent by its cause: a repeat of a first start finds its run; a start-over
//   ends the open run (`restarted`), opens the next number and moves the current run; a repeat of
//   the same redo request finds the run it opened; a stranded reset (`endRun`) ends the run and
//   clears the current one, and the next start opens the next number.
// - `place` finds or makes each step and round along the path: placed twice → the same ids; a
//   round's opening is its first placement's; rounds are numbered per step; a phase step nests
//   under its phase's round; parallel placements of one round answer one round.
// - the readers order runs and rounds by number, steps by index, records by creation, and
//   `currentRunRecords` holds the current run's records only.
//
// Run against the store-backed ports over the in-memory CR store in `pnpm check`
// (RunHistory.fake.spec.ts, one-cr-store 6.1).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  Placement,
  RoundPathLevel,
  Seat,
} from '../../src/change-requests/core/domain/run-history.js';
import type { IRecordPlacement } from '../../src/change-requests/core/ports/RecordPlacement.port.js';
import type { IRunHistory } from '../../src/change-requests/core/ports/RunHistory.port.js';

export interface RunHistoryContractHarness {
  placement: IRecordPlacement;
  history: IRunHistory;
  // A change request with no run yet; its id.
  seedChangeRequest(): Promise<string>;
  // A redo request of that change request; its id.
  seedRedoRequest(changeRequestId: string): Promise<string>;
  // An activity record of the change request, written with its placement the way the executor's
  // insert will write it, created at `createdAt`; its id.
  seedRecord(input: {
    changeRequestId: string;
    activityType: string;
    placement: Placement;
    createdAt: Date;
  }): Promise<string>;
  teardown?(): Promise<void>;
}

const SINGLE: Seat = { kind: 'single', key: 'main' };

function at(ms: number): Date {
  return new Date(Date.UTC(2026, 10, 1, 12, 0, 0, ms));
}

function level(over: Partial<RoundPathLevel> = {}): RoundPathLevel {
  return {
    stepKey: 'default-cr-2',
    phaseNumber: null,
    stepIndex: 2,
    kind: 'gate_cycle',
    round: 1,
    gateCycle: 1,
    phaseId: null,
    ...over,
  };
}

function phaseStep(phaseNumber: number, stepKey: string, rounds: [number, number, number]) {
  return [
    level({
      stepKey: 'default-cr-10',
      stepIndex: 10,
      kind: 'child_workflow',
      round: rounds[0],
      gateCycle: null,
    }),
    level({
      stepKey: `phase-${String(phaseNumber)}`,
      stepIndex: phaseNumber,
      kind: 'phase',
      phaseNumber,
      round: rounds[1],
      gateCycle: null,
    }),
    level({ stepKey, stepIndex: 0, phaseNumber, round: rounds[2] }),
  ];
}

export function describeRunHistoryContract(
  name: string,
  factory: () => Promise<RunHistoryContractHarness>,
): void {
  describe(`IRunHistory + IRecordPlacement contract — ${name}`, () => {
    let h: RunHistoryContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('a first start opens run 1 and makes it current; a repeat finds the same run', async () => {
      const cr = await h.seedChangeRequest();
      expect(await h.history.currentRun(cr)).toBeNull();
      const first = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: 'auth0|ada',
      });
      expect(first).toMatchObject({
        changeRequestId: cr,
        number: 1,
        reason: 'start',
        redoRequestId: null,
        startedBy: 'auth0|ada',
        endedAt: null,
        endReason: null,
        source: 'workflow',
      });
      const again = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: 'auth0|ada',
      });
      expect(again.id).toBe(first.id);
      expect((await h.history.currentRun(cr))?.id).toBe(first.id);
      expect(await h.history.runs(cr)).toHaveLength(1);
    });

    it('a start-over ends the open run and opens the next; its repeat finds that run', async () => {
      const cr = await h.seedChangeRequest();
      const first = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const redo = await h.seedRedoRequest(cr);
      const second = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'restart', redoRequestId: redo },
        startedBy: 'auth0|ada',
      });
      expect(second).toMatchObject({ number: 2, reason: 'restart', redoRequestId: redo });
      const repeat = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'restart', redoRequestId: redo },
        startedBy: 'auth0|ada',
      });
      expect(repeat.id).toBe(second.id);
      // A start after a start-over is a repeat of the run that is open.
      const start = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      expect(start.id).toBe(second.id);
      const runs = await h.history.runs(cr);
      expect(runs.map((run) => [run.number, run.endReason])).toEqual([
        [1, 'restarted'],
        [2, null],
      ]);
      expect(runs[0]?.id).toBe(first.id);
      expect(runs[0]?.endedAt).toBeInstanceOf(Date);
      expect((await h.history.currentRun(cr))?.id).toBe(second.id);
    });

    it('a stranded reset ends the run and clears the current; the next start opens run 2', async () => {
      const cr = await h.seedChangeRequest();
      expect(
        await h.placement.endRun({ changeRequestId: cr, reason: 'stranded_reset' }),
      ).toBeNull();
      const first = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const ended = await h.placement.endRun({ changeRequestId: cr, reason: 'stranded_reset' });
      expect(ended).toMatchObject({ id: first.id, endReason: 'stranded_reset' });
      expect(await h.history.currentRun(cr)).toBeNull();
      expect(await h.history.currentRunRecords(cr)).toEqual([]);
      expect(
        await h.placement.endRun({ changeRequestId: cr, reason: 'stranded_reset' }),
      ).toBeNull();
      const next = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      expect(next).toMatchObject({ number: 2, reason: 'restart', redoRequestId: null });
      expect((await h.history.currentRun(cr))?.id).toBe(next.id);
    });

    it('placing twice answers the same ids; the round keeps its first opening', async () => {
      const cr = await h.seedChangeRequest();
      const run = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const once = await h.placement.place({
        changeRequestId: cr,
        runNumber: 1,
        path: [level()],
        seat: SINGLE,
        source: 'workflow',
      });
      const twice = await h.placement.place({
        changeRequestId: cr,
        runNumber: 1,
        path: [level({ openedBy: 'send_back', gateCycle: 2 })],
        seat: { kind: 'panel_member', key: 'm1' },
        source: 'inferred',
      });
      expect(once.runId).toBe(run.id);
      expect(twice.runId).toBe(run.id);
      expect(twice.roundId).toBe(once.roundId);
      expect(twice.seat).toEqual({ kind: 'panel_member', key: 'm1' });
      const [step] = await h.history.stepsOf(run.id);
      expect(step).toMatchObject({
        runId: run.id,
        parentRoundId: null,
        stepKey: 'default-cr-2',
        stepIndex: 2,
        kind: 'gate_cycle',
        phaseNumber: null,
      });
      const rounds = await h.history.roundsOf(step?.id ?? '');
      expect(rounds).toHaveLength(1);
      expect(rounds[0]).toMatchObject({
        id: once.roundId,
        number: 1,
        openedBy: 'first',
        redoRequestId: null,
        gateCycle: 1,
        source: 'workflow',
      });
    });

    it('numbers rounds per step, each with the opening it was placed with', async () => {
      const cr = await h.seedChangeRequest();
      const run = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const redo = await h.seedRedoRequest(cr);
      const place = (over: Partial<RoundPathLevel>) =>
        h.placement.place({
          changeRequestId: cr,
          runNumber: 1,
          path: [level(over)],
          seat: SINGLE,
          source: 'workflow',
        });
      const r1 = await place({ round: 1, gateCycle: 1 });
      const r2 = await place({ round: 2, gateCycle: 2 });
      const r3 = await place({ round: 3, gateCycle: 1, openedBy: 'redo', redoRequestId: redo });
      const other = await place({ stepKey: 'default-cr-3', stepIndex: 3, round: 1 });
      expect(new Set([r1.roundId, r2.roundId, r3.roundId, other.roundId]).size).toBe(4);
      const steps = await h.history.stepsOf(run.id);
      expect(steps.map((step) => step.stepKey)).toEqual(['default-cr-2', 'default-cr-3']);
      const rounds = await h.history.roundsOf(steps[0]?.id ?? '');
      expect(rounds.map((round) => [round.number, round.openedBy, round.redoRequestId])).toEqual([
        [1, 'first', null],
        [2, 'send_back', null],
        [3, 'redo', redo],
      ]);
      expect(await h.history.roundsOf(steps[1]?.id ?? '')).toHaveLength(1);
    });

    it('nests a phase step under its phase under implementation, one phase step across rounds', async () => {
      const cr = await h.seedChangeRequest();
      const run = await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const place = (path: RoundPathLevel[]) =>
        h.placement.place({
          changeRequestId: cr,
          runNumber: 1,
          path,
          seat: SINGLE,
          source: 'workflow',
        });
      const dev1 = await place(phaseStep(1, 'developer', [1, 1, 1]));
      const dev2 = await place(phaseStep(1, 'developer', [1, 1, 2]));
      const review = await place(phaseStep(1, 'code_review', [1, 1, 1]));
      const phase2 = await place(phaseStep(2, 'developer', [1, 1, 1]));

      const [impl] = await h.history.stepsOf(run.id);
      expect(impl).toMatchObject({ stepKey: 'default-cr-10', kind: 'child_workflow' });
      const [implRound] = await h.history.roundsOf(impl?.id ?? '');
      const phases = await h.history.childStepsOf(implRound?.id ?? '');
      expect(phases.map((p) => [p.stepKey, p.kind, p.phaseNumber])).toEqual([
        ['phase-1', 'phase', 1],
        ['phase-2', 'phase', 2],
      ]);
      const [phase1Round] = await h.history.roundsOf(phases[0]?.id ?? '');
      const phase1Steps = await h.history.childStepsOf(phase1Round?.id ?? '');
      expect(phase1Steps.map((s) => [s.stepKey, s.phaseNumber, s.parentRoundId])).toEqual([
        ['code_review', 1, phase1Round?.id],
        ['developer', 1, phase1Round?.id],
      ]);
      const developer = phase1Steps.find((s) => s.stepKey === 'developer');
      const devRounds = await h.history.roundsOf(developer?.id ?? '');
      expect(devRounds.map((r) => r.id)).toEqual([dev1.roundId, dev2.roundId]);
      expect(review.roundId).not.toBe(dev1.roundId);
      expect(phase2.roundId).not.toBe(dev1.roundId);
      // The top level holds implementation alone: phases and their steps are nested.
      expect(await h.history.stepsOf(run.id)).toHaveLength(1);
    });

    it('parallel placements of one round answer one round', async () => {
      const cr = await h.seedChangeRequest();
      await h.placement.openRun({ changeRequestId: cr, cause: { kind: 'start' }, startedBy: null });
      const members = await Promise.all(
        ['m1', 'm2', 'm3', 'm4'].map((key) =>
          h.placement.place({
            changeRequestId: cr,
            runNumber: 1,
            path: phaseStep(1, 'developer', [1, 1, 1]),
            seat: { kind: 'panel_member', key },
            source: 'workflow',
          }),
        ),
      );
      expect(new Set(members.map((m) => m.roundId)).size).toBe(1);
      expect(members.map((m) => m.seat.key)).toEqual(['m1', 'm2', 'm3', 'm4']);
    });

    it('refuses a run the change request does not have, and a bad path', async () => {
      const cr = await h.seedChangeRequest();
      await expect(
        h.placement.place({
          changeRequestId: cr,
          runNumber: 1,
          path: [level()],
          seat: SINGLE,
          source: 'workflow',
        }),
      ).rejects.toThrow(/no run 1/);
      await h.placement.openRun({ changeRequestId: cr, cause: { kind: 'start' }, startedBy: null });
      await expect(
        h.placement.place({
          changeRequestId: cr,
          runNumber: 1,
          path: [],
          seat: SINGLE,
          source: 'workflow',
        }),
      ).rejects.toThrow(/bad placement path/);
    });

    it('lists a round’s records and the current run’s records, by creation', async () => {
      const cr = await h.seedChangeRequest();
      await h.placement.openRun({ changeRequestId: cr, cause: { kind: 'start' }, startedBy: null });
      const place = (seat: Seat, round = 1) =>
        h.placement.place({
          changeRequestId: cr,
          runNumber: 1,
          path: [level({ round })],
          seat,
          source: 'workflow',
        });
      const member = await place({ kind: 'panel_member', key: 'm1' });
      const consolidator = await place({ kind: 'panel_consolidator', key: 'consolidator' });
      const later = await place(SINGLE, 2);
      const b = await h.seedRecord({
        changeRequestId: cr,
        activityType: 'solution_architect',
        placement: consolidator,
        createdAt: at(200),
      });
      const a = await h.seedRecord({
        changeRequestId: cr,
        activityType: 'solution_architect',
        placement: member,
        createdAt: at(100),
      });
      const c = await h.seedRecord({
        changeRequestId: cr,
        activityType: 'solution_architect',
        placement: later,
        createdAt: at(300),
      });

      const round1 = await h.history.recordsOfRound(member.roundId);
      expect(round1.map((r) => [r.id, r.seat])).toEqual([
        [a, { kind: 'panel_member', key: 'm1' }],
        [b, { kind: 'panel_consolidator', key: 'consolidator' }],
      ]);
      expect(round1[0]).toMatchObject({
        activityType: 'solution_architect',
        runId: member.runId,
        roundId: member.roundId,
      });
      expect((await h.history.currentRunRecords(cr)).map((r) => r.id)).toEqual([a, b, c]);

      // A start-over: the old run's records are no longer the current run's.
      const redo = await h.seedRedoRequest(cr);
      await h.placement.openRun({
        changeRequestId: cr,
        cause: { kind: 'restart', redoRequestId: redo },
        startedBy: null,
      });
      expect(await h.history.currentRunRecords(cr)).toEqual([]);
      expect(await h.history.recordsOfRound(member.roundId)).toHaveLength(2);
    });
  });
}
