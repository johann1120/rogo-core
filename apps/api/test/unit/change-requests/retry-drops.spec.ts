// _plans/push-failure-and-redo-recovery.md 4.3 — a retry that drops finished work says so, and
// `explain_cr` does not suggest it on its own word. CR-15 (prod, 2026-11-04): "Retry the failed
// step" hid three dropped commits, the developer's round-2 fixes among them.

import type { CrNextAction } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { whatARetryDrops } from '../../../src/change-requests/core/agent-interface/retry-drops.js';
import { nextActionWithPreview } from '../../../src/change-requests/core/next-actions/next-action-view.js';

const RETRY: CrNextAction = {
  tool: 'retry_step',
  also: ['explain_cr', 'cr_logs'],
  link: null,
  says: 'Retry the failed step.',
  offers: [],
};

function preview(commits: { sha: string; subject: string }[], verdicts: number) {
  return {
    target: { scope: 'phase' as const, stepIndex: 2, phaseId: 'p2', label: 'Phase 2: Code review' },
    branch: {
      head: 'h',
      startsOver: false,
      resetTo: 'r',
      notReset: null,
      dropped: { count: commits.length, commits },
      base: { branch: 'develop', sha: null, ahead: 0, clean: null, conflicts: [] },
    },
    verdicts: Array.from({ length: verdicts }, () => ({
      step: 'Phase 2: Code review',
      activityType: 'local_verification',
      verdict: 'rejected',
    })),
  };
}

const CR15 = preview(
  [
    { sha: '1dac34bd4365', subject: 'Phase 2: fix the locale tags' },
    { sha: 'a38730fb5944', subject: 'Phase 2: round 2 fixes' },
    { sha: 'c639b8bf427b', subject: 'Phase 2: Code review findings' },
  ],
  2,
);

describe('whatARetryDrops', () => {
  it('names the commits and the review verdicts a gate rewind drops', () => {
    const says = whatARetryDrops(CR15);
    expect(says).toContain('Phase 2: Code review');
    expect(says).toContain('3 commits');
    expect(says).toContain('a38730f Phase 2: round 2 fixes');
    expect(says).toContain('2 review verdicts');
  });

  // A branch holds code commits only (_plans/cr-lands-as-one-commit.md 1.2): each by its short sha
  // and subject.
  it('names every dropped commit by its short sha and subject', () => {
    expect(
      whatARetryDrops(preview([{ sha: '1234567890ab', subject: 'fix: locale tags' }], 0)),
    ).toBe('It redoes from Phase 2: Code review and drops 1 commit (1234567 fix: locale tags).');
  });

  it('nothing finished dropped: nothing to say', () => {
    expect(whatARetryDrops(preview([], 0))).toBeNull();
  });
});

describe('nextActionWithPreview', () => {
  it('a retry that drops finished work: the preview is suggested first', () => {
    const next = nextActionWithPreview(RETRY, CR15);
    expect(next.tool).toBe('redo_preview');
    expect(next.also).toContain('retry_step');
    expect(next.says).toContain('3 commits');
  });

  it('a retry that drops nothing stays the suggestion', () => {
    expect(nextActionWithPreview(RETRY, preview([], 0))).toBe(RETRY);
  });

  it('no preview, or another suggestion: unchanged', () => {
    expect(nextActionWithPreview(RETRY, null)).toBe(RETRY);
    const resume: CrNextAction = { ...RETRY, tool: 'resume_cr' };
    expect(nextActionWithPreview(resume, CR15)).toBe(resume);
  });
});
