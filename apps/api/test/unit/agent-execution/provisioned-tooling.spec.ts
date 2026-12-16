// Rogo's provisioned tooling (`/rogo-verdict`) is never part of a change —
// the fake git service honours the same exclusion the real one writes to
// `<bare>/info/exclude`, so a whole-tree commit in a spec cannot carry it.
//
// Only DEV worktrees carry the skill now (Phase 13 stopped provisioning the
// command into CR worktrees), and they share the bare repo's exclude list — so
// the rule still has to hold. The legacy command path stays excluded for the
// worktrees that still carry it.

import { describe, expect, it } from 'vitest';

import {
  devVerdictSkillFiles,
  PROVISIONED_TOOLING_PATHS,
} from '../../../src/agent-execution/core/domain/slash-commands.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

describe('provisioned tooling is excluded from commits', () => {
  it('every provisioned tooling path is in the exclusion list, the legacy command too', () => {
    for (const f of devVerdictSkillFiles('feature/cr-1-tooling'))
      expect(PROVISIONED_TOOLING_PATHS).toContain(f.relPath);
    expect(PROVISIONED_TOOLING_PATHS).toContain('.claude/commands/rogo-verdict.md');
  });

  it('the fake commitAll skips the tooling and commits the real change', async () => {
    const store = createInMemoryStore();
    const git = new FakeGitService(store);
    await git.ensureBareClone('repo-1', 'https://example.com/r.git');
    const wt = await git.createWorktree('repo-1', 'cr-1', 'feature/cr-1-tooling', 'main');
    for (const f of devVerdictSkillFiles('feature/cr-1-tooling'))
      await git.writeFile(wt.path, f.relPath, f.content);
    await git.writeFile(wt.path, 'README.md', '# changed\n');
    const r = await git.commitAll(wt.path, 'docs');
    expect(r.committed).toBe(true);
    const fake = [...store.worktrees.values()].find((w) => w.branch === wt.branch);
    expect(fake?.commits.at(-1)?.paths).toEqual(['README.md']);
    // Tooling alone is a clean tree.
    const wt2 = await git.createWorktree('repo-1', 'cr-2', 'feature/cr-2-tooling', 'main');
    for (const f of devVerdictSkillFiles('feature/cr-1-tooling'))
      await git.writeFile(wt2.path, f.relPath, f.content);
    await expect(git.commitAll(wt2.path, 'noop')).resolves.toEqual({ committed: false, sha: null });
  });
});
