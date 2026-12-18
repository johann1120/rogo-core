// The BaseMoves contract against its fake: what the Dispatcher's specs stand
// on must behave like the git adapter. The adapter's run is
// test/integration/git-base-moves.int.spec.ts.

import { randomUUID } from 'node:crypto';
import { compileAreaIndexFromFiles } from '../../src/governance/core/code-map-driven-governance/area-map.js';
import { FakeBaseMoves } from '../../src/shared/core/ports/__fakes__/FakeBaseMoves.js';

import { CODE_MAP, describeBaseMovesContract } from './BaseMoves.contract.js';

describeBaseMovesContract('FakeBaseMoves', async () => {
  const fake = new FakeBaseMoves();
  const files = new Map(Object.entries(CODE_MAP));
  const index = await compileAreaIndexFromFiles([...files.keys()], (p) =>
    Promise.resolve(files.get(p) ?? null),
  );
  return {
    port: fake,
    addRepository: (at) => {
      const repositoryId = randomUUID();
      const first = fake.addRepository(repositoryId, {
        index,
        at,
        files: ['README.md', ...Object.keys(CODE_MAP)],
      });
      return Promise.resolve({ repositoryId, first });
    },
    land: (repositoryId, files, at, subject) =>
      Promise.resolve(fake.land(repositoryId, files, at, subject)),
    landEdits: (repositoryId, edits, at, author) =>
      Promise.resolve(fake.landEdits(repositoryId, edits, at, author)),
    merge: (repositoryId, branch, at, changeRequestId) =>
      Promise.resolve(fake.merge(repositoryId, branch, at, changeRequestId)),
    forcePush: (repositoryId, to, files, at) =>
      Promise.resolve(fake.forcePush(repositoryId, to, files, at)),
  };
});
