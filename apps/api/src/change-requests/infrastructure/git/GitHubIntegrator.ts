// Lands a feature branch on the target branch for GitHub repos: push the
// feature branch, open a PR, then — when the caller asked for it — squash-merge
// it: ONE commit on the target, saying what landingCommitMessage says, the PR
// named in it (_plans/cr-lands-as-one-commit.md 2.2).
// The CR row says whether to merge (`autoMerge`, default true; a cr:test run
// says false and stops at the open PR). GitHub computes mergeability
// asynchronously after PR creation, so the merge is retried with a short
// backoff; if it still won't merge (branch protection / conflict) the PR is
// left open and the CR still finishes successfully (non-fatal). Every merge
// attempt that fails is logged with its error and GitHub's status and body:
// only the last one survives in the note.

import { setTimeout as sleep } from 'node:timers/promises';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import type { IGitAuthProvider } from '../../../shared/core/ports/GitAuthProvider.port.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { parseGitHubSlug } from '../../core/domain/github-slug.js';
import { httpFailureOf } from '../../core/domain/http-failure.js';
import { landingCommitMessage } from '../../core/domain/landing-commit-message.js';
import type {
  IChangeIntegrator,
  IntegrateParams,
  IntegrateResult,
} from '../../core/ports/ChangeIntegrator.port.js';

export class GitHubIntegrator implements IChangeIntegrator {
  constructor(
    private readonly git: IGitService,
    private readonly auth: IGitAuthProvider,
  ) {}

  integrate(params: IntegrateParams): Promise<IntegrateResult> {
    return withRunContext({ changeRequestId: params.changeRequestId }, () =>
      this.integrateInFrame(params),
    );
  }

  private async integrateInFrame(params: IntegrateParams): Promise<IntegrateResult> {
    const { repoId, repoUrl, featureBranch, targetBranch, title, body, merge } = params;
    const log = getLogger();

    const ahead = await this.git.commitsAhead(repoId, targetBranch, featureBranch);
    if (ahead === 0) {
      log.info({ featureBranch, targetBranch }, 'integrator.github.nothing_to_integrate');
      return { merged: false, prUrl: null, mergeSha: null, note: 'no changes to integrate' };
    }

    // Make sure origin has the latest feature branch before opening the PR.
    await this.git.pushBranch(repoId, repoUrl, featureBranch, { retry: params.limits.push });

    const { owner, repo } = parseGitHubSlug(repoUrl);
    const client = await this.auth.getClient();
    const pr = await client.createPullRequest({
      owner,
      repo,
      title,
      body,
      head: featureBranch,
      base: targetBranch,
    });
    log.info(
      { prNumber: pr.number, prUrl: pr.url, featureBranch, targetBranch, merge },
      'integrator.github.pr_opened',
    );

    // The deliverable is the PR. A run told not to merge stops here, so the
    // same scenario can be run again and again against a target branch it
    // never moves.
    if (!merge) {
      return {
        merged: false,
        prUrl: pr.url,
        mergeSha: null,
        note: 'PR left open: merge not requested',
      };
    }

    const message = landingCommitMessage({
      crNumber: params.crNumber,
      crTitle: params.crTitle,
      phaseSummaries: params.phaseSummaries,
      prUrl: pr.url,
    });
    let lastError = '';
    for (let attempt = 1; attempt <= params.limits.mergeAttempts; attempt++) {
      try {
        const { sha } = await client.mergePullRequest({
          owner,
          repo,
          pullNumber: pr.number,
          mergeMethod: 'squash',
          commitTitle: message.title,
          commitMessage: message.body,
        });
        log.info(
          { prNumber: pr.number, mergeSha: sha, attempts: attempt },
          'integrator.github.merged',
        );
        return { merged: true, prUrl: pr.url, mergeSha: sha };
      } catch (error) {
        lastError = errorMessage(error);
        // A retry: GitHub computes mergeability after the PR opens.
        log.warn(
          {
            err: error,
            prNumber: pr.number,
            attempt,
            of: params.limits.mergeAttempts,
            ...httpFailureOf(error),
          },
          'integrator.github.merge_attempt_failed',
        );
        if (attempt < params.limits.mergeAttempts) await sleep(params.limits.mergeBackoffMs);
      }
    }
    // Couldn't auto-merge (not mergeable yet / branch protection / conflict).
    // Leave the PR open — non-fatal (P8-D6).
    log.warn(
      { prNumber: pr.number, attempts: params.limits.mergeAttempts, lastError },
      'integrator.github.pr_left_open',
    );
    return { merged: false, prUrl: pr.url, mergeSha: null, note: `PR left open: ${lastError}` };
  }
}
