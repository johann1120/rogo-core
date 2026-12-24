// Redo a finished step (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): where a redo
// lands, which runs it replaces, the reset point, which request blocks work, and who gets the
// instructions. Pure; the git half runs against real git in prepare-redo.int.spec.ts.

import { describe, expect, it } from 'vitest';

import {
  blockingRedo,
  redoInstructionsFor,
  refusalOf,
} from '../../../src/change-requests/core/pipeline/redo/applied.js';
import {
  findResetPoint,
  headRecordOf,
  latestRun,
  resetCandidates,
  runBoundaries,
} from '../../../src/change-requests/core/pipeline/redo/reset-point.js';
import {
  crTarget,
  phaseTarget,
  replayedSteps,
  supersedesPhases,
  underPrefix,
} from '../../../src/change-requests/core/pipeline/redo/target.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { at, KEYS, record, recordedDefinition, redoRequest } from '../../_helpers/redo.js';

const DEF = recordedDefinition();

describe('the redo target', () => {
  it('a CR step: its key prefix with the separator, and its label', () => {
    expect(crTarget(DEF, 2)).toMatchObject({
      scope: 'cr',
      stepIndex: 2,
      phaseId: null,
      stepKey: 'default-cr-2--',
      label: 'Solution Architect',
    });
    expect(crTarget(DEF, 3)).toMatchObject({ stepKey: 'default-cr-3--', label: 'Design review' });
  });

  it('the phases step is the implementation: every phase’s first step a model runs', () => {
    // The phases step: 9 since the test decision took 6 (test-determination 3.3).
    const target = crTarget(DEF, 9);
    expect(target).toMatchObject({
      scope: 'implementation',
      stepKey: 'phase-*--default-phase-1--',
      label: 'The implementation',
    });
    // The phase planner is a system step that reads no prompt: the instructions go to the
    // developer, the first step a model runs.
    expect(underPrefix(target.stepKey, KEYS.phase(1, 1, 'developer'))).toBe(true);
    expect(underPrefix(target.stepKey, KEYS.phase(12, 1, 'developer'))).toBe(true);
    expect(underPrefix(target.stepKey, KEYS.phase(1, 0, 'phase_planner'))).toBe(false);
  });

  it('a phase’s own step names the phase', () => {
    expect(phaseTarget(DEF, 1, { id: 'p-1', phaseNumber: 2 })).toMatchObject({
      scope: 'phase',
      stepIndex: 1,
      phaseId: 'p-1',
      phaseNumber: 2,
      stepKey: 'phase-2--default-phase-1--',
      label: 'Phase 2: Developer',
    });
  });

  it('the separator keeps step 1 from matching step 10', () => {
    expect(underPrefix('default-cr-1--', 'default-cr-13--cr_closer/cycle-1')).toBe(false);
    expect(underPrefix('default-cr-1--', KEYS.triage)).toBe(true);
  });

  it('replays from the target to the end, the phases step expanded into each phase', () => {
    // From the plan gate (8): the phases step (9), then the merge gate and the closing (10-13).
    const steps = replayedSteps(DEF, crTarget(DEF, 8), [1, 2]);
    expect(steps.map((s) => s.prefix)).toEqual([
      'default-cr-8--',
      ...[1, 2].flatMap((n) => [0, 1, 2, 3, 4, 5].map((k) => `phase-${n}--default-phase-${k}--`)),
      'default-cr-10--',
      'default-cr-11--',
      'default-cr-12--',
      'default-cr-13--',
    ]);
    const inPhase = replayedSteps(DEF, phaseTarget(DEF, 2, { id: 'p', phaseNumber: 1 }), [1, 2]);
    expect(inPhase.map((s) => s.prefix)).toEqual([
      ...[2, 3, 4, 5].map((k) => `phase-1--default-phase-${k}--`),
      ...[0, 1, 2, 3, 4, 5].map((k) => `phase-2--default-phase-${k}--`),
      'default-cr-10--',
      'default-cr-11--',
      'default-cr-12--',
      'default-cr-13--',
    ]);
    const lastPhase = replayedSteps(DEF, phaseTarget(DEF, 4, { id: 'p', phaseNumber: 2 }), [1, 2]);
    expect(lastPhase.map((s) => s.prefix)).toEqual([
      'phase-2--default-phase-4--',
      'phase-2--default-phase-5--',
      'default-cr-10--',
      'default-cr-11--',
      'default-cr-12--',
      'default-cr-13--',
    ]);
  });

  it('supersedes the phases for a CR-level redo at or before the build only', () => {
    expect(supersedesPhases(DEF, crTarget(DEF, 2))).toBe(true);
    expect(supersedesPhases(DEF, crTarget(DEF, 9))).toBe(true);
    expect(supersedesPhases(DEF, crTarget(DEF, 10))).toBe(false);
    expect(supersedesPhases(DEF, phaseTarget(DEF, 1, { id: 'p', phaseNumber: 1 }))).toBe(false);
  });
});

describe('the reset point', () => {
  const ancestry = new Map<string, string[]>([
    // head → its ancestors (itself included)
    ['h-merge', ['h-merge', 'h-design', 'h-review', 'h-main', 'h-start']],
    ['h-now', ['h-now', 'h-plan', 'h-review', 'h-design', 'h-start']],
  ]);
  const git: Pick<IGitService, 'mergeBase'> = {
    mergeBase: (_repo, a, b) =>
      Promise.resolve(ancestry.get(b)?.includes(a) === true ? a : 'h-start'),
  };

  it('a run starts after the newest applied redo before its latest record', () => {
    const records = [
      record('a', KEYS.design, 1, { headAtStart: 'h-a' }),
      record('b', KEYS.design, 2, { headAtStart: 'h-b' }),
      record('c', KEYS.design, 10, { headAtStart: 'h-c' }),
      record('d', KEYS.design, 11, { headAtStart: 'h-d' }),
    ].map((r) => headRecordOf(r));
    expect(latestRun(records, 'default-cr-2--', []).map((r) => r.headAtStart)).toEqual([
      'h-a',
      'h-b',
      'h-c',
      'h-d',
    ]);
    const boundaries = runBoundaries([
      redoRequest({ number: 1, appliedAt: at(5) }),
      redoRequest({ number: 2, appliedAt: null, outcome: 'superseded' }),
      redoRequest({ number: 3, appliedAt: at(20) }),
    ]);
    expect(boundaries).toEqual([at(5), at(20)]);
    expect(latestRun(records, 'default-cr-2--', boundaries).map((r) => r.headAtStart)).toEqual([
      'h-c',
      'h-d',
    ]);
  });

  it('is the first replayed step whose latest run started from an ancestor of HEAD', async () => {
    const records = [
      // The design ran before 9a: no head.
      record('d', KEYS.design, 1),
      record('r1', KEYS.designReview(1), 2, { headAtStart: 'h-review' }),
      record('r2', KEYS.designRevise(2), 3, { headAtStart: 'h-review-2' }),
      record('p', 'default-cr-7--release_planner/cycle-1', 4, { headAtStart: 'h-plan' }),
    ].map((r) => headRecordOf(r));
    const steps = replayedSteps(DEF, crTarget(DEF, 2), []);
    const candidates = resetCandidates(steps, records, []);
    expect(candidates.map((c) => c.head)).toEqual(['h-review', 'h-plan']);
    expect((await findResetPoint(git, 'repo', candidates, 'h-now'))?.head).toBe('h-review');
    // A candidate an earlier reset dropped is skipped.
    const dropped = [{ prefix: 'x--', label: 'x', head: 'h-gone' }, ...candidates];
    expect((await findResetPoint(git, 'repo', dropped, 'h-now'))?.head).toBe('h-review');
    expect(await findResetPoint(git, 'repo', [], 'h-now')).toBeNull();
  });

  it('a second redo after an update from main returns to the merge the redone step started from', async () => {
    const records = [
      record('d1', KEYS.design, 1, { headAtStart: 'h-start' }),
      // Redo 1 applied at minute 5 merged main; the design ran again from the merge.
      record('d2', KEYS.design, 6, { headAtStart: 'h-merge' }),
    ].map((r) => headRecordOf(r));
    const boundaries = runBoundaries([redoRequest({ number: 1, appliedAt: at(5) })]);
    const candidates = resetCandidates(
      replayedSteps(DEF, crTarget(DEF, 2), []),
      records,
      boundaries,
    );
    expect((await findResetPoint(git, 'repo', candidates, 'h-merge'))?.head).toBe('h-merge');
  });
});

describe('what blocks work', () => {
  it('the newest request, when its update from main conflicted or its preparation failed', () => {
    const conflicted = redoRequest({
      number: 2,
      outcome: 'update_conflicted',
      conflict: ['src/a.ts', 'src/b.ts'],
      headBefore: 'h',
    });
    expect(blockingRedo([redoRequest({ number: 1, outcome: 'applied' }), conflicted])).toBe(
      conflicted,
    );
    expect(refusalOf(conflicted)).toBe('Update from main conflicted in src/a.ts, src/b.ts');

    const pushRefused = redoRequest({ outcome: 'failed', headBefore: 'h', reason: 'moved' });
    expect(refusalOf(pushRefused)).toBe('Redo 1 could not be prepared: moved');
    expect(blockingRedo([pushRefused])).toBe(pushRefused);
  });

  it('not a failed signal, an older request, or a newer one that supersedes it', () => {
    expect(blockingRedo([redoRequest({ outcome: 'failed', headBefore: null })])).toBeNull();
    expect(
      blockingRedo([
        redoRequest({ number: 1, outcome: 'update_conflicted' }),
        redoRequest({ number: 2 }),
      ]),
    ).toBeNull();
    expect(blockingRedo([])).toBeNull();
  });
});

describe('the instructions', () => {
  const applied = redoRequest({
    number: 2,
    stepKey: 'default-cr-3--',
    instructions: 'Name the failure modes.',
    requestedBy: 'auth0|ada',
    appliedAt: at(10),
    outcome: 'applied',
  });

  it('reach every activity of the target step’s first cycle after it was applied', () => {
    for (const key of [KEYS.designReview(1), 'default-cr-3--design_review_security/cycle-1']) {
      expect(redoInstructionsFor([applied], key, at(11))).toEqual({
        number: 2,
        from: 'auth0|ada',
        text: 'Name the failure modes.',
      });
    }
  });

  it('and nothing else: not a later cycle, not a later step, not before it was applied', () => {
    expect(redoInstructionsFor([applied], KEYS.designRevise(2), at(11))).toBeNull();
    expect(redoInstructionsFor([applied], KEYS.designReview(2), at(11))).toBeNull();
    expect(redoInstructionsFor([applied], KEYS.detailedDesign, at(11))).toBeNull();
    expect(redoInstructionsFor([applied], KEYS.designReview(1), at(9))).toBeNull();
  });

  it('only the newest applied request’s, and none when it has none', () => {
    const later = redoRequest({ number: 3, stepKey: 'default-cr-8--', appliedAt: at(20) });
    expect(redoInstructionsFor([applied, later], KEYS.designReview(1), at(21))).toBeNull();
    const pending = redoRequest({ number: 3, stepKey: 'default-cr-3--', instructions: 'x' });
    expect(redoInstructionsFor([applied, pending], KEYS.designReview(1), at(11))?.number).toBe(2);
  });

  it('the implementation’s go to each phase’s first model step; a system names itself', () => {
    const build = redoRequest({
      stepKey: 'phase-*--default-phase-1--',
      instructions: 'Keep the migration separate.',
      requestedBy: 'system:dispatcher',
      appliedAt: at(10),
    });
    expect(redoInstructionsFor([build], KEYS.phase(2, 1, 'developer'), at(11))?.from).toBe(
      'Dispatcher',
    );
    expect(redoInstructionsFor([build], KEYS.phase(2, 0, 'phase_planner'), at(11))).toBeNull();
  });
});
