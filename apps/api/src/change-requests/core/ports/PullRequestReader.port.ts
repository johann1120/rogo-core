// A change request's pull request and the checks on its head, read from its repository's host
// (_plans/cr-assist-tool-limits.md, 5.3). Host-agnostic, as the integrator is: the host is decided
// in one place, `IIntegratorResolver.pullRequestsFor` beside `forRepo`
// (ChangeIntegrator.port.ts). A host without pull requests (a `file://` repository) answers none.

export interface PullRequestView {
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged';
  // Whether the host can merge it as it stands; null while the host has not worked it out.
  mergeable: boolean | null;
  // The latest review of each reviewer, taken together: any asks for changes, else any approves.
  reviewDecision: 'approved' | 'changes_requested' | null;
  draft: boolean;
}

export interface CheckRunView {
  name: string;
  // `queued`, `in_progress`, `completed`, as the host says it.
  status: string;
  // Set once completed: `success`, `failure`, `cancelled`, `skipped`, …
  conclusion: string | null;
  url: string | null;
}

export interface BranchPullRequest {
  // The branch's newest pull request, open or not; null when it has none.
  pr: PullRequestView | null;
  // The check runs on the pull request's head (else the branch's own head).
  checks: CheckRunView[];
  // The pull request's head commit; null without one.
  headSha: string | null;
}

export interface IPullRequestReader {
  forBranch(repo: { repoUrl: string }, branch: string): Promise<BranchPullRequest>;
}

// What a host without pull requests answers.
export const NO_PULL_REQUEST: BranchPullRequest = { pr: null, checks: [], headSha: null };
