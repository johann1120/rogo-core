// The run-history rules (_plans/activity-data-model.md 1.4, `core/domain/run-history.ts`): the
// seat of a call, why a round opened, the shape of a placement path, and which run a start opens.

import { describe, expect, it } from 'vitest';

import type { PanelExecution } from '../../../../src/change-requests/core/domain/activity-panel.js';
import {
  type CrRun,
  levelOpening,
  pathProblem,
  placementPath,
  type RoundPathLevel,
  roundOpening,
  roundPathOf,
  runOpening,
  seatOf,
} from '../../../../src/change-requests/core/domain/run-history.js';

function level(over: Partial<RoundPathLevel> = {}): RoundPathLevel {
  return {
    stepKey: 'default-cr-9',
    phaseNumber: null,
    stepIndex: 9,
    kind: 'activity',
    round: 1,
    gateCycle: null,
    phaseId: null,
    ...over,
  };
}

const PHASE_PATH: RoundPathLevel[] = [
  level({ stepKey: 'implementation', kind: 'child_workflow', stepIndex: 10 }),
  level({ stepKey: 'phase-2', kind: 'phase', phaseNumber: 2, stepIndex: 1, phaseId: 'p2' }),
  level({ stepKey: 'developer', phaseNumber: 2, stepIndex: 0, kind: 'gate_cycle', gateCycle: 1 }),
];

function run(over: Partial<CrRun>): CrRun {
  return {
    id: 'r1',
    changeRequestId: 'cr',
    number: 1,
    reason: 'start',
    redoRequestId: null,
    startedAt: new Date(0),
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'workflow',
    ...over,
  };
}

describe('seatOf', () => {
  it('is the single seat without a panel, the member key for a member, one consolidator', () => {
    const noPanel: PanelExecution | undefined = undefined;
    expect(seatOf(noPanel)).toEqual({ kind: 'single', key: 'main' });
    expect(seatOf({ role: 'member', key: 'm2', agentId: 'a' })).toEqual({
      kind: 'panel_member',
      key: 'm2',
    });
    expect(
      seatOf({
        role: 'consolidator',
        agentId: 'a',
        assignmentId: 'x',
        level: 2,
        memberRecordIds: [],
        panelKeys: ['m1', 'm2'],
      }),
    ).toEqual({ kind: 'panel_consolidator', key: 'consolidator' });
  });
});

describe('roundOpening', () => {
  it('is first on cycle 1 or none, send_back past 1, redo with its request over any cycle', () => {
    expect(roundOpening({ cycle: 1 })).toEqual({ openedBy: 'first', redoRequestId: null });
    expect(roundOpening({ cycle: undefined })).toEqual({ openedBy: 'first', redoRequestId: null });
    expect(roundOpening({ cycle: 3 })).toEqual({ openedBy: 'send_back', redoRequestId: null });
    expect(roundOpening({ cycle: 1, appliedRedoRequestId: 'rr' })).toEqual({
      openedBy: 'redo',
      redoRequestId: 'rr',
    });
  });
});

describe('levelOpening and placementPath', () => {
  it('takes a level that says its opening; an outer level reads its gate cycle', () => {
    expect(levelOpening(level({ openedBy: 'redo', redoRequestId: 'rr' }))).toEqual({
      openedBy: 'redo',
      redoRequestId: 'rr',
    });
    // A request id only goes with a redo.
    expect(levelOpening(level({ openedBy: 'first', redoRequestId: 'rr' }))).toEqual({
      openedBy: 'first',
      redoRequestId: null,
    });
    expect(levelOpening(level({ gateCycle: 2 })).openedBy).toBe('send_back');
    expect(levelOpening(level()).openedBy).toBe('first');
  });

  it('copies the top-level opening onto the innermost level only, never over its own', () => {
    const path = placementPath({ placement: PHASE_PATH, openedBy: 'redo', redoRequestId: 'rr' });
    expect(path?.[2]).toMatchObject({ openedBy: 'redo', redoRequestId: 'rr' });
    expect(path?.[0]?.openedBy).toBeUndefined();
    expect(PHASE_PATH[2]?.openedBy).toBeUndefined();
    const own = placementPath({
      placement: [level({ openedBy: 'send_back' })],
      openedBy: 'first',
    });
    expect(own?.[0]?.openedBy).toBe('send_back');
    expect(placementPath({ openedBy: 'first' })).toBeUndefined();
    expect(placementPath({ placement: [] })).toBeUndefined();
  });
});

describe('pathProblem and roundPathOf', () => {
  it('accepts a CR step and a phase step under its phase, keyed like CrState.rounds', () => {
    expect(pathProblem([level()])).toBeNull();
    expect(pathProblem(PHASE_PATH)).toBeNull();
    expect(roundPathOf([level()])).toBe('default-cr-9');
    expect(roundPathOf(PHASE_PATH.slice(0, 2))).toBe('implementation/phase-2');
    expect(roundPathOf(PHASE_PATH)).toBe('implementation/phase-2/developer');
  });

  it('refuses an empty path, a round below 1, a seat in a key, and a misnested phase', () => {
    expect(pathProblem([])).toMatch(/empty/);
    expect(pathProblem([level({ round: 0 })])).toMatch(/round 0/);
    expect(pathProblem([level({ stepKey: 'x~m1' })])).toMatch(/step key/);
    expect(pathProblem([level(), level({ stepKey: 'developer' })])).toMatch(/not a phase/);
    expect(pathProblem([level({ kind: 'phase', stepKey: 'phase-1', phaseNumber: 1 })])).toMatch(
      /is a phase/,
    );
    const wrongNumber = [...PHASE_PATH];
    wrongNumber[1] = level({ stepKey: 'phase-3', kind: 'phase', phaseNumber: 2 });
    expect(pathProblem(wrongNumber)).toMatch(/does not match/);
    const otherPhase = [...PHASE_PATH];
    otherPhase[2] = level({ stepKey: 'developer', phaseNumber: 1 });
    expect(pathProblem(otherPhase)).toMatch(/not in phase 2/);
    expect(pathProblem([...PHASE_PATH, level()])).toMatch(/at most 3/);
    expect(() => roundPathOf([])).toThrow(/bad placement path/);
  });
});

describe('runOpening', () => {
  it('opens run 1 as start on a first start, and a repeat finds it', () => {
    expect(runOpening({ kind: 'start' }, [])).toEqual({
      kind: 'open',
      number: 1,
      reason: 'start',
      redoRequestId: null,
      ends: null,
    });
    const first = run({});
    expect(runOpening({ kind: 'start' }, [first])).toEqual({ kind: 'existing', run: first });
  });

  it('a start-over ends the open run and opens the next; a repeat of its request finds it', () => {
    const first = run({});
    expect(runOpening({ kind: 'restart', redoRequestId: 'rr' }, [first])).toEqual({
      kind: 'open',
      number: 2,
      reason: 'restart',
      redoRequestId: 'rr',
      ends: first,
    });
    const second = run({ id: 'r2', number: 2, reason: 'restart', redoRequestId: 'rr' });
    const ended = { ...first, endedAt: new Date(1), endReason: 'restarted' as const };
    expect(runOpening({ kind: 'restart', redoRequestId: 'rr' }, [ended, second])).toEqual({
      kind: 'existing',
      run: second,
    });
  });

  it('after a stranded reset, the next start opens the next number as a restart', () => {
    const ended = run({ endedAt: new Date(1), endReason: 'stranded_reset' });
    expect(runOpening({ kind: 'start' }, [ended])).toEqual({
      kind: 'open',
      number: 2,
      reason: 'restart',
      redoRequestId: null,
      ends: null,
    });
  });
});
