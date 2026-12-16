// What a target repository keeps of a change request's records — the design decisions and policy
// files an approval promotes, the known facts handed to it, a code map it changed — committed on
// the CR branch as a code commit of its own (_plans/cr-lands-as-one-commit.md 2.4), so the one
// landing commit carries them. The CR folder is never among them: a path under it is dropped (the
// git adapter would leave it out anyway). One owner for the executor's commit of a delivery's
// promoted files and the closer's sweep before landing.

import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { keptRecordsCommitMessage } from '../domain/code-commit-message.js';

import { CHANGE_REQUESTS_DIR } from './layout.js';

export interface KeptRecordsInput {
  readonly worktreePath: string;
  // The repository: its `settings.git` identity commits.
  readonly repositoryId: string;
  readonly crNumber: number;
  readonly branch: string;
  // Repository-relative paths (files or folders) to commit.
  readonly paths: readonly string[];
}

export async function commitKeptRecords(
  git: Pick<IGitService, 'commitAll'>,
  input: KeptRecordsInput,
): Promise<{ committed: boolean; sha: string | null }> {
  const paths = input.paths.filter(
    (path) => path !== CHANGE_REQUESTS_DIR && !path.startsWith(`${CHANGE_REQUESTS_DIR}/`),
  );
  if (paths.length === 0) return { committed: false, sha: null };
  return await git.commitAll(input.worktreePath, keptRecordsCommitMessage(input.crNumber), {
    paths,
    expectedBranch: input.branch,
    repoId: input.repositoryId,
  });
}
