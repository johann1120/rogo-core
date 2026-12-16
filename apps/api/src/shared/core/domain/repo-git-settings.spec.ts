import { describe, expect, it } from 'vitest';

import { crBranch } from '../../../change-requests/core/deliverables/layout.js';
import { readRepoGitSettings } from './repo-git-settings.js';

describe('readRepoGitSettings', () => {
  it('no settings: Rogo Bot commits, CR branches under feature/', () => {
    expect(readRepoGitSettings({})).toEqual({ author: null, crBranchPrefix: 'feature' });
    expect(readRepoGitSettings(null)).toEqual({ author: null, crBranchPrefix: 'feature' });
  });

  it("the repository's identity and prefix", () => {
    const s = readRepoGitSettings({
      git: { authorName: ' Johann ', authorEmail: 'johann@shyfox.ai', crBranchPrefix: 'johann' },
    });
    expect(s).toEqual({
      author: { name: 'Johann', email: 'johann@shyfox.ai' },
      crBranchPrefix: 'johann',
    });
    expect(crBranch(6, 'locale', s.crBranchPrefix)).toBe('johann/cr-6-locale');
  });

  it('a nested prefix is a ref path', () => {
    expect(readRepoGitSettings({ git: { crBranchPrefix: 'users/johann' } }).crBranchPrefix).toBe(
      'users/johann',
    );
  });

  it('an identity git cannot carry, or half of one, is ignored', () => {
    for (const git of [
      { authorName: 'Johann' },
      { authorEmail: 'johann@shyfox.ai' },
      { authorName: 'J <x>', authorEmail: 'johann@shyfox.ai' },
      { authorName: 'Johann', authorEmail: 'not-an-email' },
      { authorName: '', authorEmail: 'johann@shyfox.ai' },
    ]) {
      expect(readRepoGitSettings({ git }).author).toBeNull();
    }
  });

  it('a prefix that is not a ref path falls back to feature', () => {
    for (const crBranchPrefix of ['', 'a..b', '/johann', 'johann/', '-x', 'x.lock', 'a b', 7]) {
      expect(readRepoGitSettings({ git: { crBranchPrefix } }).crBranchPrefix).toBe('feature');
    }
  });
});
