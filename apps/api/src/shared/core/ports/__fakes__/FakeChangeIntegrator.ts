// In-memory IChangeIntegrator + IIntegratorResolver for tests. The resolver
// returns one integrator regardless of host so cr_closer handler tests stay
// offline (no git, no Octokit).

import type {
  IChangeIntegrator,
  IIntegratorResolver,
  IntegrateParams,
  IntegrateResult,
} from '../../../../change-requests/core/ports/ChangeIntegrator.port.js';
import {
  type BranchPullRequest,
  type IPullRequestReader,
  NO_PULL_REQUEST,
} from '../../../../change-requests/core/ports/PullRequestReader.port.js';

export class FakeChangeIntegrator implements IChangeIntegrator {
  public readonly calls: IntegrateParams[] = [];
  private result: IntegrateResult;

  constructor(result?: Partial<IntegrateResult>) {
    this.result = {
      merged: result?.merged ?? true,
      prUrl: result?.prUrl ?? null,
      mergeSha: result?.mergeSha ?? '0'.repeat(40),
      ...(result?.note !== undefined && { note: result.note }),
    };
  }

  setResult(result: IntegrateResult): void {
    this.result = result;
  }

  integrate(params: IntegrateParams): Promise<IntegrateResult> {
    this.calls.push(params);
    return Promise.resolve(this.result);
  }
}

// A branch's pull request and checks, scripted by `<repoUrl>#<branch>` (5.3); unscripted: none, as
// a host without pull requests answers. `fails` makes every read reject with it.
export class FakePullRequestReader implements IPullRequestReader {
  readonly reads: { repoUrl: string; branch: string }[] = [];
  readonly answers = new Map<string, BranchPullRequest>();
  fails: Error | null = null;

  forBranch(repo: { repoUrl: string }, branch: string): Promise<BranchPullRequest> {
    this.reads.push({ repoUrl: repo.repoUrl, branch });
    if (this.fails !== null) return Promise.reject(this.fails);
    const answer = this.answers.get(`${repo.repoUrl}#${branch}`) ?? NO_PULL_REQUEST;
    return Promise.resolve(structuredClone(answer));
  }
}

export class FakeIntegratorResolver implements IIntegratorResolver {
  constructor(
    private readonly integrator: IChangeIntegrator,
    readonly pullRequests: FakePullRequestReader = new FakePullRequestReader(),
  ) {}

  forRepo(_repoUrl: string): IChangeIntegrator {
    return this.integrator;
  }

  pullRequestsFor(_repoUrl: string): IPullRequestReader {
    return this.pullRequests;
  }
}
