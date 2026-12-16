// A branch's pull request and the check runs on its head, on GitHub
// (_plans/cr-assist-tool-limits.md, 5.3), through the App installation token as `GitHubIntegrator`
// gets it (`IGitAuthProvider.getClient`). Reads only. Needs the App's `pull_requests:read` and
// `checks:read`.

import type { IGitAuthProvider } from '../../../shared/core/ports/GitAuthProvider.port.js';
import { parseGitHubSlug } from '../../core/domain/github-slug.js';
import type {
  BranchPullRequest,
  IPullRequestReader,
  PullRequestView,
} from '../../core/ports/PullRequestReader.port.js';

export class GitHubPullRequestReader implements IPullRequestReader {
  constructor(private readonly auth: Pick<IGitAuthProvider, 'getClient'>) {}

  async forBranch(repo: { repoUrl: string }, branch: string): Promise<BranchPullRequest> {
    const { owner, repo: name } = parseGitHubSlug(repo.repoUrl);
    const client = await this.auth.getClient();
    const found = await client.findPullRequest({ owner, repo: name, branch });
    // The checks on the pull request's head, else on the branch's own.
    const checks = await client.listCheckRuns({
      owner,
      repo: name,
      ref: found?.headSha ?? `heads/${branch}`,
    });
    if (found === null) return { pr: null, checks, headSha: null };
    const pr: PullRequestView = {
      number: found.number,
      url: found.url,
      state: found.merged ? 'merged' : found.state,
      mergeable: found.mergeable,
      reviewDecision: found.reviewDecision,
      draft: found.draft,
    };
    return { pr, checks, headSha: found.headSha };
  }
}
