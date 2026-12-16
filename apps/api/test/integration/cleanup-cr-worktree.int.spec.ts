// Phase 10 — the cancel-path cleanup activity resolves the repo from the CR
// and removes its worktree (idempotent).

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeCleanupCrWorktreeFn } from '../../src/change-requests/infrastructure/temporal/activities/cleanup-cr-worktree.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { workerPortsFromRegistry } from '../../src/shared/infrastructure/temporal/worker-ports.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

async function createCr(harness: TestHarness): Promise<{ id: string; branch: string }> {
  // Started, so it has its branch and worktree: a draft has neither until it
  // starts (stage 2, chunk 4c).
  const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'cleanup cr',
    requirements: 'r',
    start: true,
  });
  expect(res.status).toBe(201);
  const { id, featureBranchName } = res.body.data as {
    id: string;
    featureBranchName: string | null;
  };
  if (featureBranchName === null) throw new Error('createCr: no branch recorded');
  return { id, branch: featureBranchName };
}

const worktreeKey = (crId: string): string => `${TEST_IDS.repositoryId}/${crId}`;

describe('cleanupCrWorktreeFn', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('keeps every worktree when document capture fails, before any destructive cleanup', async () => {
    const { id, branch } = await createCr(harness);
    const ports = workerPortsFromRegistry();
    await ports.git.createDevWorktree(TEST_IDS.repositoryId, id, branch, 'johann');
    vi.spyOn(ports.crDocuments, 'capture').mockRejectedValueOnce(new Error('document store down'));
    const remove = vi.spyOn(ports.git, 'removeWorktree');
    const removeDev = vi.spyOn(ports.git, 'removeDevWorktree');
    await expect(
      makeCleanupCrWorktreeFn(ports)({ correlationId: 'corr-retention', changeRequestId: id }),
    ).rejects.toThrow('document store down');
    expect(remove).not.toHaveBeenCalled();
    expect(removeDev).not.toHaveBeenCalled();
    expect(await ports.git.worktreeExists(TEST_IDS.repositoryId, id)).toBe(true);
    expect(await ports.git.listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual(['johann']);
  });

  it('removes the worktree for the CR', async () => {
    const { id } = await createCr(harness);
    expect(harness.store.worktrees.has(worktreeKey(id))).toBe(true);

    await makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
      correlationId: 'corr-1',
      changeRequestId: id,
    });
    expect(harness.store.worktrees.has(worktreeKey(id))).toBe(false);
  });

  // VS Code remote sessions (Phase 2): a dev worktree holds real uncommitted
  // and unpushed work in a real editor. The CR reaching completion does not
  // prove the dev finished.
  it('reaps a dev worktree whose work is pushed', async () => {
    const { id, branch } = await createCr(harness);
    await getGitService().createDevWorktree(TEST_IDS.repositoryId, id, branch, 'johann');
    expect(await getGitService().listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual(['johann']);

    await makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
      correlationId: 'corr-1',
      changeRequestId: id,
    });
    expect(await getGitService().listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual([]);
  });

  it("KEEPS a dev worktree with unpushed commits, and still removes Rogo's", async () => {
    const { id, branch } = await createCr(harness);
    const git = getGitService();
    const dev = await git.createDevWorktree(TEST_IDS.repositoryId, id, branch, 'johann');
    await git.writeFile(dev.path, 'wip.txt', 'not pushed\n');
    await git.commitAll(dev.path, 'dev work');
    expect(
      await git.devWorktreeUnpushed(TEST_IDS.repositoryId, id, branch, 'johann'),
    ).toBeGreaterThan(0);

    await makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
      correlationId: 'corr-1',
      changeRequestId: id,
    });

    // Their work survives; Rogo's own worktree still goes.
    expect(await git.listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual(['johann']);
    expect(harness.store.worktrees.has(worktreeKey(id))).toBe(false);
  });

  // box-disk-maintenance 5.7: zero unpushed commits is not enough — a file the
  // dev never committed is work too.
  it("KEEPS a dev worktree with uncommitted files, and still removes Rogo's", async () => {
    const { id, branch } = await createCr(harness);
    const git = getGitService();
    const dev = await git.createDevWorktree(TEST_IDS.repositoryId, id, branch, 'johann');
    await git.writeFile(dev.path, 'scratch.txt', 'never committed\n');
    expect(await git.devWorktreeUnpushed(TEST_IDS.repositoryId, id, branch, 'johann')).toBe(0);

    await makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
      correlationId: 'corr-1',
      changeRequestId: id,
    });

    expect(await git.listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual(['johann']);
    expect(harness.store.worktrees.has(worktreeKey(id))).toBe(false);
  });

  it('KEEPS a dev worktree whose state cannot be read', async () => {
    const { id, branch } = await createCr(harness);
    const git = getGitService();
    const dev = await git.createDevWorktree(TEST_IDS.repositoryId, id, branch, 'johann');
    (git as FakeGitService).localWork.set(dev.path, {
      state: 'unreadable',
      reason: 'git status failed',
    });

    await makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
      correlationId: 'corr-1',
      changeRequestId: id,
    });

    expect(await git.listDevWorktrees(TEST_IDS.repositoryId, id)).toEqual(['johann']);
  });

  it('is a no-op when the CR is gone (does not throw)', async () => {
    await expect(
      makeCleanupCrWorktreeFn(workerPortsFromRegistry())({
        correlationId: 'corr-1',
        changeRequestId: '00000000-0000-4000-8000-0000000000ff',
      }),
    ).resolves.toBeUndefined();
  });
});
