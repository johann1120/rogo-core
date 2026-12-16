/* eslint-disable security/detect-non-literal-fs-filename -- Paths are scoped to temporary test directories. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitWorkspace } from '../../../src/change-requests/infrastructure/git/worktree-docs/GitWorkspace.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';
import { describeWorkspaceContract } from '../../port-contracts/Workspace.contract.js';

describeWorkspaceContract('GitWorkspace', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-workspace-'));
  return {
    port: new GitWorkspace(
      new SimpleGitService(
        root,
        new FakeGitAuthProvider(),
        () => Promise.resolve('repo'),
        () => Promise.resolve('cr-1-x'),
      ),
    ),
    cr: { worktreePath: root, crDocsDir: path.join(root, '_rogo/change-requests/CR-1-x') },
    teardown: () => rm(root, { recursive: true, force: true }),
  };
});
describe('GitWorkspace containment', () => {
  it('refuses reads and writes through file or directory symlinks', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rogo-workspace-links-'));
    try {
      const dir = path.join(root, '_rogo/change-requests/CR-1-x');
      const outside = path.join(root, 'outside');
      await mkdir(dir, { recursive: true });
      await mkdir(outside);
      await writeFile(path.join(outside, 'secret'), 'original');
      await symlink(outside, path.join(dir, 'link'));
      await symlink(path.join(outside, 'secret'), path.join(dir, 'file'));
      const workspace = new GitWorkspace(
        new SimpleGitService(
          root,
          new FakeGitAuthProvider(),
          () => Promise.resolve('repo'),
          () => Promise.resolve('cr-1-x'),
        ),
      ).open({ worktreePath: root, crDocsDir: dir });
      for (const file of ['link/secret', 'file']) {
        await expect(workspace.read(file)).rejects.toThrow('symbolic link');
        await expect(workspace.write(file, 'bad')).rejects.toThrow('symbolic link');
      }
      expect(await readFile(path.join(outside, 'secret'), 'utf8')).toBe('original');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
