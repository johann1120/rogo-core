// Lands a feature branch on the target branch for local file-path repos:
// squash it into ONE commit in the bare clone (via a throwaway worktree), with
// the landing message (landingCommitMessage), then push the target so origin
// reflects it (_plans/cr-lands-as-one-commit.md 2.1). No PR concept → prUrl is
// null.

import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { landingCommitMessage } from '../../core/domain/landing-commit-message.js';
import type {
  IChangeIntegrator,
  IntegrateParams,
  IntegrateResult,
} from '../../core/ports/ChangeIntegrator.port.js';

export class LocalGitIntegrator implements IChangeIntegrator {
  constructor(private readonly git: IGitService) {}

  integrate(params: IntegrateParams): Promise<IntegrateResult> {
    return withRunContext({ changeRequestId: params.changeRequestId }, () =>
      this.integrateInFrame(params),
    );
  }

  private async integrateInFrame(params: IntegrateParams): Promise<IntegrateResult> {
    const { repoId, repoUrl, featureBranch, targetBranch, merge } = params;

    const ahead = await this.git.commitsAhead(repoId, targetBranch, featureBranch);
    if (ahead === 0) {
      getLogger().info({ featureBranch, targetBranch }, 'integrator.local.nothing_to_integrate');
      return { merged: false, prUrl: null, mergeSha: null, note: 'no changes to integrate' };
    }

    // No PR concept here, so a run told not to merge just publishes the
    // branch and leaves the target where it was.
    if (!merge) {
      await this.git.pushBranch(repoId, repoUrl, featureBranch, { retry: params.limits.push });
      return { merged: false, prUrl: null, mergeSha: null, note: 'merge not requested' };
    }

    const message = landingCommitMessage({
      crNumber: params.crNumber,
      crTitle: params.crTitle,
      phaseSummaries: params.phaseSummaries,
      prUrl: null,
    });
    const { sha } = await this.git.squashMerge(repoId, featureBranch, targetBranch, message.text);
    // Push the landed target so origin reflects it (the bare fixture origin
    // accepts pushes to a branch it doesn't have checked out).
    await this.git.pushBranch(repoId, repoUrl, targetBranch, { retry: params.limits.push });
    getLogger().info({ featureBranch, targetBranch, mergeSha: sha }, 'integrator.local.merged');
    return { merged: true, prUrl: null, mergeSha: sha };
  }
}
