import { describe, expect, it } from 'vitest';

import { activityRole, knownActivityRoleTypes } from './activityRole';

describe('activityRole', () => {
  it('has a sentence for every built-in activity type', () => {
    for (const type of knownActivityRoleTypes()) {
      const role = activityRole(type);
      expect(role, `missing role sentence for '${type}'`).toBeDefined();
      expect(role?.length).toBeGreaterThan(0);
    }
    // The registry's live types — a count check so a silently-dropped entry
    // (not just a silently-missing one) fails too. `request_intake` left it
    // in stage 2's chunk 4h: no CR runs that step any more. `answer_review_questions` joined with
    // design-review-convergence 8.4; the detailed design and its three reviewers with
    // mvp-rework 07 (design split).
    expect(knownActivityRoleTypes()).toHaveLength(30);
  });

  it('says the architect writes the high-level design, and the detail details it', () => {
    expect(activityRole('solution_architect')).toContain('high-level design');
    expect(activityRole('detailed_design')).toContain('file by file');
    expect(activityRole('detailed_design_review_l2')).toBe(
      'Reviews the detailed design at assurance level 2.',
    );
  });

  it("says the planner places the detailed design's files into phases (08)", () => {
    expect(activityRole('release_planner')).toBe(
      "Puts the detailed design's files into phases a developer can pick up.",
    );
  });

  it('says a code review may fix what it finds, at every level', () => {
    for (const level of [1, 2, 3]) {
      expect(activityRole(`code_review_l${String(level)}`)).toBe(
        `Reviews the phase's diff for defects at assurance level ${String(level)}, and may fix what it finds.`,
      );
    }
  });

  it('renders nothing for a type it does not know', () => {
    expect(activityRole('some_custom_workflow_step')).toBeUndefined();
  });

  it('renders nothing for request_intake, a dead type', () => {
    expect(activityRole('request_intake')).toBeUndefined();
  });
});
