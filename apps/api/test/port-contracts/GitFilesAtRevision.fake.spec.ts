import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { GIT_FILES_CONTENT, gitFilesAtRevisionContract } from './GitFilesAtRevision.contract.js';

gitFilesAtRevisionContract('FakeGitService', () => {
  const store = createInMemoryStore();
  store.shaTrees.set('revision', new Map(GIT_FILES_CONTENT));
  return Promise.resolve({
    reader: new FakeGitService(store),
    repository: 'repo',
    revision: 'revision',
    files: GIT_FILES_CONTENT,
    close: () => Promise.resolve(),
  });
});
