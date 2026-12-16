import { createHash } from 'node:crypto';

import { InMemoryRepositoryLog } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryRepositoryLog.js';

import { describeRepositoryLogContract } from './RepositoryLog.contract.js';

describeRepositoryLogContract('InMemoryRepositoryLog', () => {
  const log = new InMemoryRepositoryLog();
  let n = 0;
  return Promise.resolve({
    log,
    seed: (repositoryId, commits) =>
      Promise.resolve(
        commits.map((commit) => {
          n += 1;
          const sha = createHash('sha256')
            .update(`${repositoryId}:${String(n)}`)
            .digest('hex')
            .slice(0, 40);
          log.add(repositoryId, {
            sha,
            at: new Date(Date.UTC(2026, 10, 1, 0, n)),
            subject: commit.subject,
            paths: Object.keys(commit.files),
          });
          return sha;
        }),
      ),
  });
});
