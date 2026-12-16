import type { DeliverCrInput } from '../../../src/change-requests/core/state/control-inputs.js';
// The CR's worktree cleanup takes its preview down first: the repo's `stop` in
// `_rogo/deploy.yaml`, run in the worktree with the slot and CR facts a deploy
// gets (_plans/repo-targets-and-rogo-preview.md, Phase 3). A stop that fails
// never keeps the worktree. Only a `stop` that succeeded gives the CR's preview
// lease back (_plans/rogo-preview-cap-and-build.md, 3.1); a missing file, no
// `stop`, a failed or a thrown one leave it for the leftover reaper.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type { IChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { makeCleanupCrWorktreeFn } from '../../../src/change-requests/infrastructure/temporal/activities/cleanup-cr-worktree.js';
import type { IRepositoryService } from '../../../src/organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

const BRANCH = 'feature/cr-42-title';

async function worktreeWith(deployYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cleanup-preview-'));
  if (deployYaml !== null) {
    await mkdir(path.join(root, '_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo', 'deploy.yaml'), deployYaml, 'utf8');
  }
  return root;
}

function setup(worktreePath: string) {
  const removed: string[] = [];
  const cr = {
    id: 'cr-1',
    repositoryId: 'repo-1',
    crNumber: 42,
    slug: 'title',
    featureBranchName: BRANCH,
    worktreePath,
  } as ChangeRequest;
  const deployer = new FakePreviewDeployer();
  const store = createInMemoryStore();
  const inputs: DeliverCrInput[] = [];
  const deliverInput = (request: DeliverCrInput) => {
    if (store.updateShouldFail !== undefined) return Promise.reject(store.updateShouldFail);
    inputs.push(request);
    return Promise.resolve({
      accepted: true,
      inputId: `preview-${String(inputs.length)}`,
      generation: 0,
      seq: inputs.length,
    });
  };
  const leases = new TestPreviewLeases();
  const ports = {
    changeRequests: {
      findById: (id: string) => Promise.resolve(id === cr.id ? cr : null),
    } as unknown as IChangeRequestService,
    repositories: {
      findById: () => Promise.resolve({ id: 'repo-1', name: 'rogo-mvp' }),
    } as unknown as IRepositoryService,
    git: {
      listDevWorktrees: () => Promise.resolve([]),
      removeWorktree: (_repoId: string, crId: string) => {
        removed.push(crId);
        return Promise.resolve();
      },
    } as unknown as IGitService,
    crDocuments: {
      retain: () => Promise.resolve('revision'),
      write: () => Promise.resolve(),
      capture: () => Promise.resolve(),
    },
    previewDeployer: deployer,
    previewLeases: leases,
  };
  const cleanup = makeCleanupCrWorktreeFn(ports, { deliverInput });
  return {
    store,
    deployer,
    leases,
    inputs,
    // The CR holds its preview's lease (max 1), and another CR waits for it.
    async holdLease() {
      await leases.tryAcquire({
        changeRequestId: cr.id,
        repositoryId: 'repo-1',
        workflowId: 'wf-cr-1',
        max: 1,
      });
      await leases.tryAcquire({
        changeRequestId: 'cr-2',
        repositoryId: 'repo-1',
        workflowId: 'wf-cr-2',
        max: 1,
      });
    },
    removed,
    run: () => cleanup({ correlationId: 'corr-1', changeRequestId: cr.id }),
  };
}

describe('cleanupCrWorktreeFn — the preview', () => {
  it('runs the repo’s stop at the CR’s slot, then removes the worktree', async () => {
    const root = await worktreeWith(
      'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n  - --volumes\nenv:\n  PREVIEW_PORT_BASE: "5300"\n',
    );
    const { deployer, removed, run } = setup(root);

    await run();

    expect(deployer.stops).toHaveLength(1);
    expect(deployer.calls).toHaveLength(0);
    const stop = deployer.stops[0];
    expect(stop?.worktreePath).toBe(root);
    expect(stop?.opts.command).toEqual(['scripts/down.sh', '--volumes']);
    expect(stop?.opts.slot).toEqual({ port: 5300 + 2, containerName: 'rogo-preview-rogo-mvp-42' });
    expect(stop?.opts.crFacts).toEqual({
      crNumber: 42,
      crSlug: 'title',
      branch: BRANCH,
      repoName: 'rogo-mvp',
    });
    expect(removed).toEqual(['cr-1']);
  });

  it('a stop that throws still removes the worktree', async () => {
    const root = await worktreeWith('command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n');
    const { deployer, removed, run } = setup(root);
    deployer.stopResult = () => {
      throw new Error('docker gone');
    };

    await expect(run()).resolves.toBeUndefined();
    expect(removed).toEqual(['cr-1']);
  });

  it('a stop that exits non-zero still removes the worktree', async () => {
    const root = await worktreeWith('command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n');
    const { deployer, removed, run } = setup(root);
    deployer.stopResult = (opts) => ({
      command: opts.command.join(' '),
      exitCode: 1,
      outputTail: 'no such project',
    });

    await run();
    expect(deployer.stops).toHaveLength(1);
    expect(removed).toEqual(['cr-1']);
  });

  it('no deploy.yaml, or one with no stop, runs nothing', async () => {
    for (const yaml of [null, 'command:\n  - scripts/up.sh\n', 'command: not-an-array\n']) {
      const { deployer, removed, run } = setup(await worktreeWith(yaml));
      await run();
      expect(deployer.stops).toHaveLength(0);
      expect(removed).toEqual(['cr-1']);
    }
  });

  describe('the preview lease', () => {
    const STOPPING = 'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n';

    it('a stop that succeeded releases the lease and wakes the waiters', async () => {
      const t = setup(await worktreeWith(STOPPING));
      await t.holdLease();

      await t.run();

      expect(t.deployer.stops).toHaveLength(1);
      expect(t.leases.rows.has('cr-1')).toBe(false);
      expect(t.leases.rows.get('cr-2')?.state).toBe('waiting');
      expect(t.inputs).toEqual([
        expect.objectContaining({ changeRequestId: 'cr-2', action: { kind: 'preview_available' } }),
      ]);
      expect(t.removed).toEqual(['cr-1']);
    });

    it('a stop that exits non-zero keeps the lease', async () => {
      const t = setup(await worktreeWith(STOPPING));
      await t.holdLease();
      t.deployer.stopResult = (opts) => ({
        command: opts.command.join(' '),
        exitCode: 2,
        outputTail: 'compose failed',
      });

      await t.run();

      expect(t.leases.rows.get('cr-1')?.state).toBe('held');
      expect(t.inputs).toEqual([]);
      expect(t.removed).toEqual(['cr-1']);
    });

    it('a stop that throws keeps the lease', async () => {
      const t = setup(await worktreeWith(STOPPING));
      await t.holdLease();
      t.deployer.stopResult = () => {
        throw new Error('docker gone');
      };

      await t.run();

      expect(t.leases.rows.get('cr-1')?.state).toBe('held');
      expect(t.inputs).toEqual([]);
      expect(t.removed).toEqual(['cr-1']);
    });

    it('no deploy.yaml, no stop, or an invalid file keeps the lease', async () => {
      for (const yaml of [null, 'command:\n  - scripts/up.sh\n', 'command: not-an-array\n']) {
        const t = setup(await worktreeWith(yaml));
        await t.holdLease();

        await t.run();

        expect(t.deployer.stops).toHaveLength(0);
        expect(t.leases.rows.get('cr-1')?.state).toBe('held');
        expect(t.inputs).toEqual([]);
        expect(t.removed).toEqual(['cr-1']);
      }
    });

    it('a release that fails still removes the worktree', async () => {
      const t = setup(await worktreeWith(STOPPING));
      await t.holdLease();
      t.leases.release = () => Promise.reject(new Error('database down'));

      await expect(t.run()).resolves.toBeUndefined();
      expect(t.removed).toEqual(['cr-1']);
    });

    it('a waiter that cannot be signalled does not stop the release or the cleanup', async () => {
      const t = setup(await worktreeWith(STOPPING));
      await t.holdLease();
      t.store.updateShouldFail = new Error('workflow not found');

      await t.run();

      expect(t.removed).toEqual(['cr-1']);
      expect(t.leases.rows.has('cr-1')).toBe(false);
      expect(t.leases.rows.get('cr-2')?.state).toBe('waiting');
    });
  });
});
