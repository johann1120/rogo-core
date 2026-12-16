// The single host conditional (P8-D5 / OCP): picks the integrator for a repo
// by URL. A new host = a new adapter + one arm here, no cr_closer change.

import type { IGitAuthProvider } from '../../../shared/core/ports/GitAuthProvider.port.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type {
  IChangeIntegrator,
  IIntegratorResolver,
} from '../../core/ports/ChangeIntegrator.port.js';
import type { IPullRequestReader } from '../../core/ports/PullRequestReader.port.js';

import { GitHubIntegrator } from './GitHubIntegrator.js';
import { GitHubPullRequestReader } from './GitHubPullRequestReader.js';
import { LocalGitIntegrator } from './LocalGitIntegrator.js';
import { LocalPullRequestReader } from './LocalPullRequestReader.js';

// Broader than SimpleGitService.needsAuth (which is https-only) — also matches
// the ssh form. The local-fixture path (file://) falls through to local, so
// pnpm check never reaches Octokit.
export function isGitHubRepo(repoUrl: string): boolean {
  return repoUrl.startsWith('https://github.com/') || repoUrl.startsWith('git@github.com:');
}

export class IntegratorResolver implements IIntegratorResolver {
  private readonly local: LocalGitIntegrator;
  private readonly github: GitHubIntegrator;
  private readonly localPullRequests = new LocalPullRequestReader();
  private readonly githubPullRequests: GitHubPullRequestReader;

  constructor(gitService: IGitService, gitAuth: IGitAuthProvider) {
    this.local = new LocalGitIntegrator(gitService);
    this.github = new GitHubIntegrator(gitService, gitAuth);
    this.githubPullRequests = new GitHubPullRequestReader(gitAuth);
  }

  forRepo(repoUrl: string): IChangeIntegrator {
    return isGitHubRepo(repoUrl) ? this.github : this.local;
  }

  // The same one host conditional, for reading a branch's pull request and checks (5.3).
  pullRequestsFor(repoUrl: string): IPullRequestReader {
    return isGitHubRepo(repoUrl) ? this.githubPullRequests : this.localPullRequests;
  }
}
