// What a change request can be redone from (_plans/one-redo-always-available.md, Phase 4): every
// step of its pipeline as the api lists it, in order — a gate named by the activity the api names
// it by, the phases step as the whole implementation, every phase's steps — each with the api's
// refusal; and the step a Dispatcher's suggestion names.

import { describe, expect, it } from 'vitest';

import { activityStep, definition, record } from '../../../shared/lib/__fixtures__/snapshot';
import { redoSnapshot as pipeline, redoStepsFor } from '../__fixtures__/redo';

import {
  defaultRedoTarget,
  redoableTargets,
  redoTargets,
  targetAtStep,
  targetForDispatchStep,
  targetForStep,
} from './redoTargets';

describe('redoTargets', () => {
  it('lists every step of the pipeline in order: CR steps, the build, every phase’s steps', () => {
    const snap = pipeline();
    expect(
      redoTargets(snap, redoStepsFor(snap)).map((t) => [
        t.label,
        t.activityType,
        t.phaseId,
        t.stepIndex,
      ]),
    ).toEqual([
      ['Solution Architect', 'solution_architect', null, 2],
      ['Design review', 'design_review_l1', null, 3],
      ['Release Planner', 'release_planner', null, 5],
      ['Plan review', 'plan_review_l1', null, 6],
      ['The implementation', 'implementation', null, 7],
      ['Developer, phase 1', 'developer', 'phase-1', 1],
      ['Code review, phase 1', 'code_review_l1', 'phase-1', 2],
      ['Developer, phase 2', 'developer', 'phase-2', 1],
      ['Code review, phase 2', 'code_review_l1', 'phase-2', 2],
    ]);
  });

  it('a refused step is listed with the api’s reason, and left out of what a redo is sent from', () => {
    const snap = pipeline();
    const targets = redoTargets(
      snap,
      redoStepsFor(snap, { 'phase-2:code_review_l1': 'The step before it is pending.' }),
    );
    const refused = targets.find((t) => t.key === 'phase-2:code_review_l1');
    expect(refused?.refusal).toEqual({
      code: 'PREDECESSOR_NOT_FINISHED',
      says: 'The step before it is pending.',
    });
    expect(redoableTargets(targets).map((t) => t.key)).not.toContain('phase-2:code_review_l1');
    expect(redoableTargets(targets)).toHaveLength(targets.length - 1);
  });

  it('nothing is listed before the api’s list is read', () => {
    expect(redoTargets(pipeline(), null)).toEqual([]);
  });

  // A redo from the definition's first step starts over on the latest target branch
  // (_plans/conversation-windows-and-detail-level.md 6.4).
  it('marks the definition’s first step as starting over, and no other', () => {
    const snap = pipeline();
    expect(
      redoTargets(snap, redoStepsFor(snap))
        .filter((t) => t.startsOver === true)
        .map((t) => t.key),
    ).toEqual(['cr:solution_architect']);
  });
});

describe('targetForStep', () => {
  const targets = redoTargets(pipeline(), redoStepsFor(pipeline()));

  it('a step is its own target; a reviewer its gate’s', () => {
    expect(targetForStep(targets, 'release_planner', null)?.label).toBe('Release Planner');
    expect(targetForStep(targets, 'design_review_l1', null)?.label).toBe('Design review');
    expect(targetForStep(targets, 'local_verification', 'phase-2')?.label).toBe(
      'Code review, phase 2',
    );
  });

  it('a phase’s step named without its phase is the latest phase’s', () => {
    expect(targetForStep(targets, 'developer', null)?.label).toBe('Developer, phase 2');
  });

  it('a step of a phase that is no longer running is its own target', () => {
    expect(targetForStep(targets, 'developer', 'phase-1')?.label).toBe('Developer, phase 1');
  });

  it('a step with nothing to redo from has none', () => {
    expect(targetForStep(targets, 'cr_closer', null)).toBeNull();
  });

  it('a redo request’s step is found by its index and phase', () => {
    expect(targetAtStep(targets, 5, null)?.label).toBe('Release Planner');
    expect(targetAtStep(targets, 2, 'phase-2')?.label).toBe('Code review, phase 2');
    expect(targetAtStep(targets, 9, null)).toBeNull();
  });
});

describe('targetForDispatchStep', () => {
  const snap = pipeline();
  const targets = redoTargets(snap, redoStepsFor(snap));

  it('the high-level design is the architect’s step; the plan what plan review reviews', () => {
    expect(targetForDispatchStep(snap, targets, 'high_level_design')?.label).toBe(
      'Solution Architect',
    );
    expect(targetForDispatchStep(snap, targets, 'plan')?.label).toBe('Release Planner');
    expect(targetForDispatchStep(snap, targets, 'implementation')?.label).toBe(
      'The implementation',
    );
  });

  // 10, step 2: the design is two steps since 07. A change request frozen before the split has no
  // detailed design to redo; one after it redoes its own step.
  it('the detailed design is its own step, and names none on a change request frozen before the split', () => {
    expect(targetForDispatchStep(snap, targets, 'detailed_design')).toBeNull();
    const split = pipeline({
      activities: [
        { activityType: 'solution_architect', displayName: 'Solution Architect' },
        { activityType: 'detailed_design', displayName: 'Detailed Design' },
      ],
      workflowDefinition: definition([
        activityStep({ id: 's2', stepIndex: 2, activityType: 'solution_architect' }),
        activityStep({ id: 's4', stepIndex: 4, activityType: 'detailed_design' }),
      ]),
      crActivityRecords: [
        record({ id: 'r1', activityType: 'solution_architect' }),
        record({ id: 'r2', activityType: 'detailed_design' }),
      ],
      phases: [],
    });
    const splitTargets = redoTargets(split, redoStepsFor(split));
    expect(targetForDispatchStep(split, splitTargets, 'detailed_design')?.label).toBe(
      'Detailed Design',
    );
    expect(targetForDispatchStep(split, splitTargets, 'high_level_design')?.label).toBe(
      'Solution Architect',
    );
  });

  it('a brief, or no step, names none; a plain Redo opens on the release plan', () => {
    expect(targetForDispatchStep(snap, targets, 'brief')).toBeNull();
    expect(targetForDispatchStep(snap, targets, null)).toBeNull();
    expect(defaultRedoTarget(snap, targets)?.label).toBe('Release Planner');
  });
});
