// cr_closer handler. Host-agnostic (P8-D5): resolves an IChangeIntegrator for
// the repo and hands it the feature branch. The CR row says whether the
// branch lands on the target (`autoMerge`, default true) or stops at the
// pushed branch + PR — a cr:test run sets it false so the same scenario can
// be run over and over against a target branch it never moves. Persists
// prUrl either way. A zero-commit CR is not an error (P8-D12); a merge conflict surfaces
// as status:'failed' (§10) — found before integrating by the merge check, which stores it
// for a person to resolve (_plans/merge-conflict-with-main.md 1.7).
//
// It lands the branch as ONE commit on the target (_plans/cr-lands-as-one-commit.md Phase 2: a local
// squash or a GitHub squash merge, the message `landingCommitMessage`'s) and then deletes the branch
// on origin. It does NOT remove the worktree: the executor writes this step's record into Rogo's
// store after this handler returns — never a commit, so nothing follows the landing on the branch —
// and the CR workflow removes the worktree once the last step is delivered (cr-workflow.ts); a
// failed integration leaves it for inspection (P8-D7).
//
// The merge gate is OPT-IN, and this handler does not decide it: it lands, or doesn't, on the
// decision the workflow TELLS it (`stepParameters.integration`). The workflow kept that from
// `integration_review`'s raw result (`integrationDecisionOf`, `retainResult`) — `approved` only for
// a PERSON's approval or the Null agent's `auto_approved` stand-in in the hermetic pipeline.
// `declined` and `none` — an explicit rejection, a step that never ran, a headless reviewer's
// `decision:'approved'` — end the CR without integrating: the branch is pushed (so the work is
// preserved and reviewable) but never merged, no PR opens. A decision it was not told fails the
// step: the CR parks with why, never "completed, nothing landed".
//
// It reads no `integration_review` record. That record is a read model the reconciler projects
// AFTER it signals the workflow, and prod nexus-pipeline CR-5's closer read it 70 ms before the
// person's approve landed there — and landed nothing. Before that, approval was the inverse — merge
// unless someone said the literal string `rejected` — and CR-8 landed on a model's three-minute
// approval because of it. Silence is not consent; a read model is not the verdict.

import { type CrIntegrationDecision, crIntegrationDecisionSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../../../shared/core/domain/types/repository.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { commitKeptRecords } from '../../../core/deliverables/kept-records.js';
import { ROGO_DIR } from '../../../core/deliverables/layout.js';
import {
  adoptedAssumptionsOf,
  withAdoptedAssumptions,
} from '../../../core/domain/adopted-assumptions.js';
import { gitLimitsForCr } from '../../../core/domain/git-limits.js';
import { httpFailureOf } from '../../../core/domain/http-failure.js';
import {
  landingPhaseSummaries,
  landingTitle,
} from '../../../core/domain/landing-commit-message.js';
import {
  assertBaseMergeable,
  BaseConflictError,
  BaseUncheckedError,
} from '../../../core/pipeline/base-conflict/index.js';
import type {
  GitIntegrationLimits,
  IIntegratorResolver,
  IntegrateResult,
} from '../../../core/ports/ChangeIntegrator.port.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';

function failed(errorMessage: string): AgentResult {
  return { status: 'failed', outputData: null, artifacts: [], errorMessage };
}

function refused(errorMessage: string): AgentResult {
  getLogger().warn({ reason: errorMessage }, 'cr_closer.refused');
  return failed(errorMessage);
}

// Not told to land: the branch was pushed, nothing lands. A decline carries its reason (the
// workflow kept it from the verdict: comments, else summary); `none` carries why nothing merged,
// rather than leaving the record silent about a change that stopped one step short of landing.
function notIntegrated(
  integration: Exclude<CrIntegrationDecision, { kind: 'approved' }>,
): AgentResult {
  const declined = integration.kind === 'declined';
  const note = declined
    ? integration.comments
    : 'no integration approval — the merge gate is opt-in';
  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: declined ? 'integration declined' : 'integration not approved',
      merged: false,
      integrated: false,
      prUrl: null,
      mergeSha: null,
      ...(note !== null && { note }),
    },
    artifacts: [],
  };
}

// Why the change request cannot land on its target branch now; null when it can.
async function refusedToLand(
  changeRequestId: string,
  activityRecordId: string,
): Promise<string | null> {
  try {
    await assertBaseMergeable({
      changeRequestId,
      activityRecordId,
      activityType: 'cr_closer',
      check: true,
    });
    return null;
  } catch (error) {
    if (error instanceof BaseConflictError || error instanceof BaseUncheckedError) {
      return error.message;
    }
    throw error;
  }
}

// What a target repository keeps of a change request's records — its design decisions
// (`_rogo/decisions/`), its known facts (`_rogo/facts/`), a code map it changed — committed on the
// branch before it lands, so the one landing commit carries them (_plans/cr-lands-as-one-commit.md
// 2.4). They are written into the worktree by the steps that make them and, since no step commits,
// wait here; the CR folder under `_rogo/` is never committed (the git adapter leaves it out). A
// worktree with no `_rogo/` has nothing to keep.
async function keepRecords(context: AgentContext, featureBranch: string): Promise<void> {
  const git = getGitService();
  const held = await git.listWorktreeFiles(context.worktreePath, ROGO_DIR);
  if (held.length === 0) return;
  const { committed, sha } = await commitKeptRecords(git, {
    worktreePath: context.worktreePath,
    repositoryId: context.repositoryId,
    crNumber: context.changeRequestNumber,
    branch: featureBranch,
    paths: [ROGO_DIR],
  });
  getLogger().info({ committed, sha }, 'cr_closer.kept_records_committed');
}

// One line per phase that changed something, for the landing commit (landingPhaseSummaries). The
// message is the only reader: phases that cannot be read leave it without them, never the close
// failed.
async function phaseSummariesOf(changeRequestId: string): Promise<string[]> {
  try {
    return landingPhaseSummaries(await getPhaseService().findByCrId(changeRequestId));
  } catch (error) {
    getLogger().warn({ err: error }, 'cr_closer.phases_unread');
    return [];
  }
}

// A landed change request's branch has no more use on origin (_plans/cr-lands-as-one-commit.md
// 2.6): the one commit on the target holds its change. Removed whatever the host; a removal that
// fails is a line, never a failed close — the change has landed.
async function deleteLandedBranch(
  repo: Repository,
  featureBranch: string,
  limits: GitIntegrationLimits,
): Promise<void> {
  try {
    await getGitService().deleteRemoteBranch(repo.id, repo.repoUrl, featureBranch, {
      retry: limits.push,
    });
    getLogger().info({ featureBranch }, 'cr_closer.branch_deleted');
  } catch (error) {
    getLogger().warn({ err: error, featureBranch }, 'cr_closer.branch_delete_failed');
  }
}

export async function closeCrHandler(
  context: AgentContext,
  resolver: IIntegratorResolver,
): Promise<AgentResult> {
  const [cr, repo] = await Promise.all([
    getChangeRequestService().findById(context.changeRequestId),
    getRepositoryService().findById(context.repositoryId),
  ]);
  if (!cr || !repo) return refused('cr_closer: change request or repository not found');

  const featureBranch = cr.featureBranchName;
  if (!featureBranch) return refused('cr_closer: CR has no feature branch');

  // The decision the workflow kept from integration_review's result, told in this step's input.
  // What the target repository keeps of the CR's records goes on the branch first, whatever lands.
  await keepRecords(context, featureBranch);

  const told = crIntegrationDecisionSchema.safeParse(context.stepParameters['integration']);
  if (!told.success) return refused('cr_closer: the workflow gave no integration decision');
  const integration = told.data;
  if (integration.kind !== 'approved') {
    const gitLimits = await gitLimitsForCr(context.changeRequestId);
    await getGitService().pushBranch(repo.id, repo.repoUrl, featureBranch, {
      retry: gitLimits.push,
    });
    getLogger().info(
      { featureBranch, integration: integration.kind, declined: integration.kind === 'declined' },
      'cr_closer.not_integrated',
    );
    return notIntegrated(integration);
  }

  // An approved close is a request to land (_plans/merge-conflict-with-main.md, Decision 2 and
  // Open decision B): the target branch may have moved since the final review, so it is
  // trial-merged first, whatever the integrator then does — merge, open a PR, or only push the
  // branch for someone to merge by hand. A conflict is stored and fails the step with the target
  // and files named; a check that cannot be made fails it with why. Either parks the CR.
  const unmergeable = await refusedToLand(cr.id, context.activityRecordId);
  if (unmergeable !== null) {
    getLogger().warn({ reason: unmergeable }, 'cr_closer.refused_to_land');
    return failed(unmergeable);
  }

  // A repo with allowDirectMerge:false never lands on the target branch
  // directly, whatever the CR's own autoMerge says — a PR (github.com
  // repos) or a pushed feature branch that goes no further are the only
  // reachable outcomes.
  const merge = repo.allowDirectMerge !== false && cr.autoMerge;

  const integrator = resolver.forRepo(repo.repoUrl);
  getLogger().info(
    {
      featureBranch,
      targetBranch: cr.targetBranch,
      integration: integration.kind,
      merge,
      autoMerge: cr.autoMerge,
      allowDirectMerge: repo.allowDirectMerge !== false,
      integrator: integrator.constructor.name,
    },
    'cr_closer.decided',
  );
  const limits = await gitLimitsForCr(context.changeRequestId);
  const phaseSummaries = await phaseSummariesOf(cr.id);
  const startedAt = Date.now();
  let result: IntegrateResult;
  try {
    result = await integrator.integrate({
      changeRequestId: cr.id,
      repoId: repo.id,
      repoUrl: repo.repoUrl,
      featureBranch,
      targetBranch: cr.targetBranch,
      title: landingTitle(cr.crNumber, cr.title),
      // The requester's own words, then the assumptions Rogo adopted on their
      // behalf (pipeline-efficiency #13), when there are any: the pull request
      // is where they look before the change lands.
      body: withAdoptedAssumptions(
        cr.description ?? `Automated change request CR-${String(cr.crNumber)}.`,
        adoptedAssumptionsOf(context.priorOutputs['design_triage']),
      ),
      crNumber: cr.crNumber,
      crTitle: cr.title,
      phaseSummaries,
      merge,
      limits,
    });
  } catch (error) {
    // Conflict / integration failure — DON'T remove the worktree (P8-D7); the
    // executor's `failed.md` is this step's record.
    const msg = errorMessage(error);
    getLogger().error(
      { err: error, durationMs: Date.now() - startedAt, ...httpFailureOf(error) },
      'cr_closer.integration_failed',
    );
    return failed(`cr_closer integration failed: ${msg}`);
  }
  getLogger().info(
    {
      merged: result.merged,
      prUrl: result.prUrl,
      mergeSha: result.mergeSha,
      ...(result.note !== undefined && { note: result.note }),
      durationMs: Date.now() - startedAt,
    },
    'cr_closer.integrated',
  );
  if (result.merged) await deleteLandedBranch(repo, featureBranch, limits);

  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: result.merged ? `merged (${result.mergeSha ?? 'no sha'})` : 'not merged',
      merged: result.merged,
      integrated: true,
      prUrl: result.prUrl,
      mergeSha: result.mergeSha,
      ...(result.note !== undefined && { note: result.note }),
    },
    artifacts: [],
  };
}
