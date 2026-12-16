/* eslint-disable security/detect-non-literal-fs-filename -- generated isolated Git fixture paths. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { GitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import {
  GIT_FILES_CONTENT,
  gitFilesAtRevisionContract,
} from '../port-contracts/GitFilesAtRevision.contract.js';

gitFilesAtRevisionContract('SimpleGitService (real Git)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-git-files-'));
  const execution = new GitExecution();
  const git = execution.client(root);
  try {
    await git
      .init()
      .addConfig('user.name', 'Fixture')
      .addConfig('user.email', 'fixture@example.test');
    for (const [name, content] of GIT_FILES_CONTENT)
      await writeFile(path.join(root, name), content);
    await git.add('.').commit('fixture');
    const revision = (await git.revparse(['HEAD'])).trim();
    const service = new SimpleGitService(
      root,
      new FakeGitAuthProvider(),
      () => Promise.resolve('target'),
      () => Promise.resolve('unused'),
    );
    await service.ensureBareClone('repo', root);
    return {
      reader: service,
      repository: 'repo',
      revision,
      files: GIT_FILES_CONTENT,
      close: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
});
