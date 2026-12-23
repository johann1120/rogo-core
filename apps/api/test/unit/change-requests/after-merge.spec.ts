/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type { IChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { makeAfterMergeFn } from '../../../src/change-requests/infrastructure/temporal/activities/after-merge.js';
import type { IRepositoryService } from '../../../src/organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';

const BRANCH = 'feature/cr-42-title';
const AFTER_MERGE =
  'afterMerge:\n  - scripts/after-merge.sh\n  - stable\ntimeoutMs: 1200000\nenv:\n  STABLE_HOST: box-1\n';

async function worktreeWith(deployYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'after-merge-'));
  if (deployYaml !== null) {
    await mkdir(path.join(root, '_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo', 'deploy.yaml'), deployYaml, 'utf8');
  }
  return root;
}

function setup(
  worktreePath: string,
  options: { branch?: string | null; repository?: { id: string; name: string } | null } = {},
) {
  const cr = {
    id: 'cr-1',
    repositoryId: 'repo-1',
    crNumber: 42,
    slug: 'title',
    featureBranchName: options.branch === undefined ? BRANCH : options.branch,
  } as ChangeRequest;
  const repository =
    options.repository === undefined ? { id: 'repo-1', name: 'rogo-mvp' } : options.repository;
  const deployer = new FakePreviewDeployer();
  const fn = makeAfterMergeFn({
    changeRequests: {
      findById: (id: string) => Promise.resolve(id === cr.id ? cr : null),
    } as unknown as IChangeRequestService,
    git: {
      resolveWorktreePath: () => Promise.resolve(worktreePath),
    } as unknown as IGitService,
    repositories: {
      findById: () => Promise.resolve(repository),
    } as unknown as IRepositoryService,
    previewDeployer: deployer,
  });
  return {
    deployer,
    run: (id = cr.id) => fn({ correlationId: 'corr-1', changeRequestId: id }),
  };
}

describe('afterMergeFn', () => {
  it('runs the repo’s afterMerge in the worktree with the CR facts, its timeout and env', async () => {
    const worktree = await worktreeWith(AFTER_MERGE);
    const { deployer, run } = setup(worktree);

    const result = await run();

    expect(result).toEqual({
      afterMerge: { kind: 'ran', command: 'scripts/after-merge.sh stable', outputTail: '' },
    });
    expect(deployer.afterMerges).toHaveLength(1);
    expect(deployer.afterMerges[0]?.worktreePath).toBe(worktree);
    expect(deployer.afterMerges[0]?.opts).toMatchObject({
      command: ['scripts/after-merge.sh', 'stable'],
      timeoutMs: 1_200_000,
      env: { STABLE_HOST: 'box-1' },
      crFacts: { crNumber: 42, crSlug: 'title', branch: BRANCH, repoName: 'rogo-mvp' },
    });
    expect(deployer.calls).toHaveLength(0);
    expect(deployer.stops).toHaveLength(0);
  });

  it('a non-zero exit is an outcome, with the command’s output, never a throw', async () => {
    const { deployer, run } = setup(await worktreeWith(AFTER_MERGE));
    deployer.afterMergeResult = (opts) => ({
      command: opts.command.join(' '),
      exitCode: 3,
      outputTail: 'stable-deploy: pipeline-service is exited',
    });

    expect(await run()).toEqual({
      afterMerge: {
        kind: 'failed',
        command: 'scripts/after-merge.sh stable',
        exitCode: 3,
        outputTail: 'stable-deploy: pipeline-service is exited',
      },
    });
  });

  it('a command that throws is an outcome', async () => {
    const { deployer, run } = setup(await worktreeWith(AFTER_MERGE));
    deployer.afterMergeResult = () => {
      throw new Error('spawn failed');
    };

    expect(await run()).toEqual({ afterMerge: { kind: 'errored', error: 'spawn failed' } });
  });

  it('runs nothing without a deploy file', async () => {
    const { deployer, run } = setup(await worktreeWith(null));

    expect(await run()).toEqual({ afterMerge: { kind: 'no_deploy_file' } });
    expect(deployer.afterMerges).toHaveLength(0);
  });

  it('runs nothing when the deploy file names no afterMerge', async () => {
    const { deployer, run } = setup(
      await worktreeWith('command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n'),
    );

    expect(await run()).toEqual({ afterMerge: { kind: 'no_after_merge' } });
    expect(deployer.afterMerges).toHaveLength(0);
    expect(deployer.stops).toHaveLength(0);
  });

  it('runs nothing on an invalid deploy file, and says why', async () => {
    const { deployer, run } = setup(await worktreeWith('afterMerge: deploy.sh\n'));

    expect(await run()).toEqual({
      afterMerge: {
        kind: 'invalid_deploy_file',
        reason: '_rogo/deploy.yaml: afterMerge must be a non-empty array of strings',
      },
    });
    expect(deployer.afterMerges).toHaveLength(0);
  });

  it('runs nothing for a repository that is gone', async () => {
    const { deployer, run } = setup(await worktreeWith(AFTER_MERGE), { repository: null });

    expect(await run()).toEqual({ afterMerge: { kind: 'no_repository' } });
    expect(deployer.afterMerges).toHaveLength(0);
  });

  it('runs nothing for a change request with no branch', async () => {
    const { deployer, run } = setup(await worktreeWith(AFTER_MERGE), { branch: null });

    expect(await run()).toEqual({ afterMerge: { kind: 'no_branch' } });
    expect(deployer.afterMerges).toHaveLength(0);
  });

  it('a missing change request is a domain error, not retried', async () => {
    const { run } = setup(await worktreeWith(AFTER_MERGE));

    await expect(run('cr-9')).rejects.toMatchObject({ nonRetryable: true });
  });
});
