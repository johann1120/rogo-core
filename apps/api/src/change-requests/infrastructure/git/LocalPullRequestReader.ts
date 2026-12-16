// A `file://` repository has no pull requests and no CI (_plans/cr-assist-tool-limits.md, 5.3):
// it answers none, so `cr_remote` says so instead of failing.

import {
  type BranchPullRequest,
  type IPullRequestReader,
  NO_PULL_REQUEST,
} from '../../core/ports/PullRequestReader.port.js';

export class LocalPullRequestReader implements IPullRequestReader {
  forBranch(_repo: { repoUrl: string }, _branch: string): Promise<BranchPullRequest> {
    return Promise.resolve(structuredClone(NO_PULL_REQUEST));
  }
}
