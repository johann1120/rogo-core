// CrHistoryBuilder resolution: exact activity type → role → base, and the
// base emits a reference to the on-disk step trail (never inlined content).

import { afterEach, describe, expect, it } from 'vitest';

import {
  type CrHistoryInput,
  type ICrHistoryBuilder,
  registerCrHistoryBuilderForActivity,
  registerCrHistoryBuilderForRole,
  resetCrHistoryBuilders,
  resolveCrHistoryBuilder,
} from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';

const input: CrHistoryInput = {
  activityType: 'cr_reviewer',
  activityRole: 'reviewer',
  crDocsDirRel: '_rogo/change-requests/CR-7-fix-it',
  stepKey: 'default-cr-8--cr_reviewer/cycle-1',
  phaseId: null,
  repositoryId: 'repo-1',
  changeRequestId: 'cr-7',
  changeRequestBranch: 'feature/cr-7-fix-it',
  worktreePath: '/wt',
  stepParameters: {},
  reviewComments: [],
};

const stub = (tag: string): ICrHistoryBuilder => ({
  build: () => Promise.resolve({ text: tag, reviewCommentsFromCycle: null }),
});

const textOf = async (activityType: string, role: string): Promise<string> =>
  (await resolveCrHistoryBuilder(activityType, role).build(input)).text;

afterEach(() => {
  resetCrHistoryBuilders();
});

describe('resolveCrHistoryBuilder', () => {
  it('base: references the step trail under the CR docs dir', async () => {
    const text = await textOf('cr_reviewer', 'reviewer');
    expect(text).toContain('## CR history');
    expect(text).toContain('_rogo/change-requests/CR-7-fix-it/steps/');
    expect(text).toContain('cycle-<n>');
    expect(text).toContain('git log');
  });

  it('role override beats base', async () => {
    registerCrHistoryBuilderForRole('reviewer', stub('ROLE'));
    expect(await textOf('cr_reviewer', 'reviewer')).toBe('ROLE');
  });

  it('exact activity override beats role and base', async () => {
    registerCrHistoryBuilderForRole('reviewer', stub('ROLE'));
    registerCrHistoryBuilderForActivity('cr_reviewer', stub('EXACT'));
    expect(await textOf('cr_reviewer', 'reviewer')).toBe('EXACT');
  });

  it('reset restores the base', async () => {
    registerCrHistoryBuilderForActivity('cr_reviewer', stub('EXACT'));
    resetCrHistoryBuilders();
    const text = await textOf('cr_reviewer', 'reviewer');
    expect(text).toContain('## CR history');
  });
});
