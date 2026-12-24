import { describe, expect, it, vi } from 'vitest';
import { verifySampleRegression } from '../../../src/change-requests/core/verification/sample-regression.js';

const repo = {
  name: 'sample-repo',
  repoUrl: 'file:///fixture/cr-smoke-T1j7k9/fixtures/sample-repo.git',
  clonePath: 'cr-smoke-X7a5K3/sample/_repos/sample-repo',
};
const context = { worktreePath: '/fixture/sample' };
const command = 'node --test test/check-number.test.mjs';
const check = { command, name: 'test', exitCode: 0, ok: true, outputTail: '' };

describe('sample regression', () => {
  it('runs the exact new test with no install', async () => {
    const verify = vi.fn().mockResolvedValue({ packageManager: 'npm', checks: [check] });
    expect((await verifySampleRegression(context, repo, { verify })).status).toBe('success');
    expect(verify).toHaveBeenCalledWith(context.worktreePath, {
      commands: [command],
      install: false,
    });
  });
  it.each([
    null,
    { ...repo, repoUrl: 'https://github.com/example/sample.git' },
    { ...repo, clonePath: 'another/repository' },
  ])('refuses another repository', async (other) => {
    const verify = vi.fn();
    expect((await verifySampleRegression(context, other, { verify })).status).toBe('blocked');
    expect(verify).not.toHaveBeenCalled();
  });
  it.each([
    { checks: [] },
    { checks: [{ ...check, exitCode: 1, ok: false }] },
    { checks: [{ ...check, reusedFrom: 'earlier' }] },
    { checks: [{ ...check, command: 'npm test' }] },
  ])('requires fresh passing evidence %j', async ({ checks }) => {
    const verify = vi.fn().mockResolvedValue({ packageManager: 'npm', checks });
    expect((await verifySampleRegression(context, repo, { verify })).status).toBe('blocked');
  });
});
