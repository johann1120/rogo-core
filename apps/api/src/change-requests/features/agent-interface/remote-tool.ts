// `cr_remote` (_plans/cr-assist-tool-limits.md, 5.4): a change request's branch here and on its
// remote, its pull request and the check runs on its head, in one read. The branch heads are the
// git port's (`headSha`, `remoteHead`, the push-pending mark); the pull request and checks come
// through the host the integrator resolver picks (`pullRequestsFor`), so nothing here knows the
// host. Reads only; a remote or host that does not answer is said, never thrown.

import type { CrBranch, CrRemoteResult, crRemoteInputSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { getGitService, pushPendingRef } from '../../../shared/core/ports/GitService.port.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import { getIntegratorResolver } from '../../core/ports/ChangeIntegrator.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';

// A sha as a sentence shows it.
const short = (sha: string | null): string => (sha === null ? 'none' : sha.slice(0, 7));

// The change request's branch and its repository's URL; null when it has no branch yet or its
// repository is gone.
async function branchTarget(
  changeRequestId: string,
): Promise<{ repoId: string; repoUrl: string; branch: string } | null> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  const branch = cr.featureBranchName;
  if (branch === null || branch === '') return null;
  const repo = await getRepositoryService().findById(cr.repositoryId);
  if (repo === null) return null;
  return { repoId: cr.repositoryId, repoUrl: repo.repoUrl, branch };
}

// Its branch (5.2): the head in Rogo's clone, on the remote, and a push still pending.
async function branchAt(target: {
  repoId: string;
  repoUrl: string;
  branch: string;
}): Promise<CrBranch> {
  const git = getGitService();
  const [local, pushPending] = await Promise.all([
    git.headSha(target.repoId, target.branch),
    git.headSha(target.repoId, pushPendingRef(target.branch)),
  ]);
  try {
    const remote = await git.remoteHead(target.repoId, target.repoUrl, target.branch);
    return {
      name: target.branch,
      local,
      remote,
      pushPending,
      remoteRead: 'read',
      remoteReason: null,
    };
  } catch (error) {
    getLogger().warn({ err: error, branch: target.branch }, 'cr_remote.remote_head.unread');
    return {
      name: target.branch,
      local,
      remote: null,
      pushPending,
      remoteRead: 'unreadable',
      remoteReason: errorMessage(error),
    };
  }
}

// The change request's branch, or null when it has none (5.2).
export async function crBranchOf(changeRequestId: string): Promise<CrBranch | null> {
  const target = await branchTarget(changeRequestId);
  return target === null ? null : branchAt(target);
}

// What a branch read says: in step, or where the clone and the remote part.
export function branchSentence(branch: CrBranch | null): string {
  if (branch === null) return 'It has no branch yet.';
  const pending =
    branch.pushPending === null
      ? ''
      : ` A step's commit ${short(branch.pushPending)} is not pushed yet (push pending): the next step pushes it first.`;
  if (branch.remoteRead === 'unreadable') {
    return `Its branch ${branch.name} is at ${short(branch.local)} here; the remote could not be read (${branch.remoteReason ?? 'it failed'}).${pending}`;
  }
  if (branch.remote === null) {
    return `Its branch ${branch.name} is at ${short(branch.local)} here and is not on the remote.${pending}`;
  }
  if (branch.local === branch.remote) {
    return `Its branch ${branch.name} is at ${short(branch.local)}, here and on the remote.${pending}`;
  }
  return `Its branch ${branch.name} differs: ${short(branch.local)} here, ${short(branch.remote)} on the remote.${pending}`;
}

function checksSentence(checks: CrRemoteResult['checks']): string {
  if (checks.length === 0) return 'No check runs on its head.';
  const failed = checks.filter(
    (c) => c.conclusion !== null && !['success', 'neutral', 'skipped'].includes(c.conclusion),
  );
  const running = checks.filter((c) => c.status !== 'completed');
  const parts = [`${String(checks.length)} check runs on its head`];
  if (failed.length > 0)
    parts.push(`${String(failed.length)} not passed (${failed.map((c) => c.name).join(', ')})`);
  if (running.length > 0) parts.push(`${String(running.length)} still running`);
  if (failed.length === 0 && running.length === 0) parts.push('all passed');
  return `${parts.join(': ')}.`;
}

export async function crRemote(
  _caller: ToolCaller,
  { changeRequestId }: z.infer<typeof crRemoteInputSchema>,
): Promise<CrRemoteResult> {
  const target = await branchTarget(changeRequestId);
  if (target === null) {
    return {
      says: 'It has no branch yet: nothing is on its remote, and it has no pull request.',
      changeRequestId,
      branch: null,
      pullRequest: null,
      checks: [],
      host: 'none',
      hostReason: null,
    };
  }
  const branch = await branchAt(target);
  const sentences = [branchSentence(branch)];
  try {
    const read = await getIntegratorResolver()
      .pullRequestsFor(target.repoUrl)
      .forBranch({ repoUrl: target.repoUrl }, target.branch);
    const pullRequest = read.pr === null ? null : { ...read.pr, headSha: read.headSha };
    if (pullRequest === null) {
      sentences.push('It has no pull request.');
    } else {
      const review =
        pullRequest.reviewDecision === null ? '' : `, review ${pullRequest.reviewDecision}`;
      const mergeable = { true: ', mergeable', false: ', not mergeable', null: '' }[
        String(pullRequest.mergeable) as 'true' | 'false' | 'null'
      ];
      sentences.push(
        `Pull request #${String(pullRequest.number)} is ${pullRequest.state}${pullRequest.draft ? ' (draft)' : ''}${mergeable}${review}: ${pullRequest.url}.`,
      );
    }
    sentences.push(checksSentence(read.checks));
    return {
      says: sentences.join(' '),
      changeRequestId,
      branch,
      pullRequest,
      checks: read.checks,
      host: 'read',
      hostReason: null,
    };
  } catch (error) {
    getLogger().warn({ err: error, changeRequestId }, 'cr_remote.host.unread');
    sentences.push(`Its pull request and checks could not be read: ${errorMessage(error)}.`);
    return {
      says: sentences.join(' '),
      changeRequestId,
      branch,
      pullRequest: null,
      checks: [],
      host: 'unreadable',
      hostReason: errorMessage(error),
    };
  }
}
