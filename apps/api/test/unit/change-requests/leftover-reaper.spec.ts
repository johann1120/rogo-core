import type { DeliverCrInput } from '../../../src/change-requests/core/state/control-inputs.js';
// The leftover reaper on fakes (box-disk-maintenance 5.9, Phase 5 verification):
// which CRs it cleans, what it proves before each removal, and how a pass
// behaves when it is slow, partly refused, stopped, or only reporting.

import { randomUUID } from 'node:crypto';

import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { DAY_MS } from '../../../src/change-requests/core/cleanup/eligibility.js';
import {
  LEASE_ATTEMPT_DEADLINE_MS,
  LeftoverReaper,
  type ReaperAction,
  type ReaperPass,
  type ReaperSettings,
} from '../../../src/change-requests/core/cleanup/leftover-reaper.js';
import { worktreeOwnerReason } from '../../../src/change-requests/core/domain/worktree-layout.js';
import { FakeCrCleanupReader } from '../../../src/change-requests/core/ports/__fakes__/FakeCrCleanupReader.js';
import { FakeCrDockerObjects } from '../../../src/change-requests/core/ports/__fakes__/FakeCrDockerObjects.js';
import type { CleanupCr } from '../../../src/change-requests/core/ports/CrCleanupReader.port.js';
import type { CrDockerKind } from '../../../src/change-requests/core/ports/CrDockerObjects.port.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

const STACK = 'rogo-local';
const OTHER_STACK = 'rogo-develop';
const NOW = new Date('2026-10-14T12:00:00.000Z');
const DEPLOY_YAML = 'command: [./deploy.sh]\nstop: [./stop.sh]\n';
const FAKE_WT_RE = /^\/fake\/repos\/([^/]+)\/worktrees\/cr-([^/]+)$/;

const byText = (a: string, b: string): number => a.localeCompare(b);

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, resolve: () => release?.() };
}

function setup(over: { stack?: string; settings?: Partial<ReaperSettings> } = {}) {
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
  const git = new FakeGitService(store);
  git.stack = STACK;
  const reader = new FakeCrCleanupReader();
  const docker = new FakeCrDockerObjects();
  const deployer = new FakePreviewDeployer();
  // The lease store's clock: a spec sets it before an acquire to date the attempt.
  let leaseClock = NOW;
  const leases = new TestPreviewLeases(undefined, () => leaseClock);
  const texts = new Map<string, string>();
  const settings: ReaperSettings = {
    mode: 'delete',
    failedGraceDays: 7,
    reconcileForceKilled: true,
    ...over.settings,
  };
  const settingsRead = vi.fn(() => Promise.resolve(settings));
  const logger = { info: vi.fn(), warn: vi.fn() };
  const verificationReconcile = vi.fn(() => Promise.resolve());
  // Every removal and stop, in order, across Docker, git and the deployer.
  const order: string[] = [];
  const realRemove = docker.remove.bind(docker);
  docker.remove = async (object) => {
    await realRemove(object);
    order.push(`${object.kind}:${object.id}`);
  };
  deployer.stopResult = (opts) => {
    order.push('preview');
    return { command: opts.command.join(' '), exitCode: 0, outputTail: '' };
  };
  const documents = { capture: vi.fn(() => Promise.resolve()) };
  const reaper = new LeftoverReaper({
    documents,
    stack: over.stack ?? STACK,
    intervalMs: 3_600_000,
    settings: settingsRead,
    reader,
    docker,
    git,
    previewDeployer: deployer,
    leases: { store: leases, deliverInput },
    verificationLeases: { reconcile: verificationReconcile },
    files: {
      exists: (p) => {
        const m = FAKE_WT_RE.exec(p);
        return m?.[1] !== undefined && m[2] !== undefined
          ? git.worktreeExists(m[1], m[2])
          : Promise.resolve(false);
      },
      readText: (p) => Promise.resolve(texts.get(p) ?? null),
    },
    now: () => NOW,
    logger,
  });

  const repoId = randomUUID();
  async function addCr(
    status: CrStatus,
    opts: {
      failedAt?: Date | null;
      cancelledAt?: Date | null;
      worktree?: boolean;
      preview?: boolean;
      crNumber?: number;
      slug?: string;
      repositoryId?: string;
      repoName?: string;
    } = {},
  ): Promise<CleanupCr> {
    const id = randomUUID();
    const repositoryId = opts.repositoryId ?? repoId;
    const branch = `feature/cr-${String(opts.crNumber ?? 1)}`;
    let worktreePath: string | null = null;
    if (opts.worktree !== false) {
      worktreePath = (await git.createWorktree(repositoryId, id, branch, 'main')).path;
      if (opts.preview === true) texts.set(`${worktreePath}/_rogo/deploy.yaml`, DEPLOY_YAML);
    }
    return reader.add({
      id,
      repositoryId,
      repoName: opts.repoName ?? 'app',
      crNumber: opts.crNumber ?? 1,
      slug: opts.slug ?? 'thing',
      status,
      worktreePath,
      featureBranchName: branch,
      failedAt: opts.failedAt ?? null,
      cancelledAt: opts.cancelledAt ?? null,
    });
  }

  // One object of each kind, labelled for `crId` on `stack`.
  function labelAll(crId: string, stack = STACK, name = 'rogo-preview-app-1') {
    const labels = { 'rogo.stack': stack, 'rogo.cr-id': crId, 'rogo.cr': '1' };
    return (['image', 'network', 'volume', 'container'] as const).map((kind) =>
      docker.add(kind, labels, { id: `${kind}-${crId}-${stack}`, name }),
    );
  }

  const worktreeGone = (cr: CleanupCr) =>
    git.worktreeExists(cr.repositoryId, cr.id).then((exists) => !exists);

  // The CR takes a preview lease whose attempt started at `at`.
  async function hold(cr: CleanupCr, at: Date = NOW): Promise<void> {
    leaseClock = at;
    const got = await leases.tryAcquire({
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      workflowId: `wf-${cr.id}`,
      max: 100,
    });
    leaseClock = NOW;
    if (!got.taken) throw new Error('lease not taken');
  }
  // The CR waits for one (max 0: nothing can be taken).
  async function wait(cr: CleanupCr | string): Promise<void> {
    const id = typeof cr === 'string' ? cr : cr.id;
    await leases.tryAcquire({
      changeRequestId: id,
      repositoryId: repoId,
      workflowId: `wf-${id}`,
      max: 0,
    });
  }
  // An active CR whose workflow is running (not force-killed).
  async function addRunning(status: CrStatus, opts: Parameters<typeof addCr>[1] = {}) {
    const cr = await addCr(status, opts);
    reader.workflows.set(cr.id, 'open');
    return cr;
  }

  return {
    store,
    git,
    reader,
    docker,
    deployer,
    texts,
    settings,
    settingsRead,
    logger,
    order,
    verificationReconcile,
    documents,
    reaper,
    addCr,
    labelAll,
    worktreeGone,
    leases,
    inputs,
    hold,
    wait,
    addRunning,
  };
}

// A completed CR with one developer worktree (`ann`), locked for it.
async function withDev(t: ReturnType<typeof setup>) {
  const done = await t.addCr('completed');
  const dev = await t.git.createDevWorktree(done.repositoryId, done.id, 'feature/cr-1', 'ann');
  return { done, devPath: dev.path };
}

const leaseActions = (pass: ReaperPass): ReaperAction[] =>
  pass.actions.filter((a) => a.target === 'preview_lease');

describe('leftover reaper', () => {
  it('delegates verification cleanup, keeping claims and run resources out of the generic sweep', async () => {
    const t = setup();
    const cr = await t.addCr('completed');
    t.labelAll(cr.id);
    const labels = { 'rogo.stack': STACK, 'rogo.cr-id': cr.id, 'rogo.verify-run': randomUUID() };
    const claim = t.docker.add('container', { ...labels, 'rogo.verify-lease': 'true' });
    const run = t.docker.add('volume', labels);
    await t.reaper.runPass();
    expect(t.verificationReconcile).toHaveBeenCalledOnce();
    expect(t.docker.has(claim.kind, claim.id)).toBe(true);
    expect(t.docker.has(run.kind, run.id)).toBe(true);
    expect(t.docker.objects.size).toBe(2);
  });

  it('reconciles verification leases even while their CR is still active', async () => {
    const t = setup();
    await t.addRunning('implementation');
    await t.reaper.runPass();
    expect(t.verificationReconcile).toHaveBeenCalledOnce();
  });

  it('continues ordinary cleanup when verification reconciliation fails', async () => {
    const t = setup();
    const cr = await t.addCr('completed');
    t.labelAll(cr.id);
    t.verificationReconcile.mockRejectedValueOnce(new Error('owned run still in use'));
    await t.reaper.runPass();
    expect(t.docker.objects.size).toBe(0);
    expect(t.logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'cr.reaper.verification_reconcile_failed',
    );
  });

  it('does not mutate verification leases in report-only mode', async () => {
    const t = setup({ settings: { mode: 'report-only' } });
    await t.reaper.runPass();
    expect(t.verificationReconcile).not.toHaveBeenCalled();
  });

  it('cleans an ended CR: preview stop, then containers, volumes and networks, images, then the worktree', async () => {
    const t = setup();
    const done = await t.addCr('completed', { preview: true });
    t.labelAll(done.id);

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([{ crId: done.id, reason: 'ended' }]);
    expect(t.order).toEqual([
      'preview',
      `container:container-${done.id}-${STACK}`,
      `volume:volume-${done.id}-${STACK}`,
      `network:network-${done.id}-${STACK}`,
      `image:image-${done.id}-${STACK}`,
    ]);
    expect(t.deployer.stops[0]?.worktreePath).toBe(done.worktreePath);
    expect(t.deployer.stops[0]?.opts.command).toEqual(['./stop.sh']);
    expect(await t.worktreeGone(done)).toBe(true);
    expect(t.docker.objects.size).toBe(0);
  });

  it('keeps a failed CR within its grace period, and the one at exactly the boundary', async () => {
    const t = setup();
    const recent = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - DAY_MS) });
    const boundary = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - 7 * DAY_MS) });
    t.labelAll(recent.id);
    t.labelAll(boundary.id, STACK, 'b');

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([]);
    expect(t.docker.objects.size).toBe(8);
    expect(await t.worktreeGone(recent)).toBe(false);
    expect(await t.worktreeGone(boundary)).toBe(false);
  });

  it('cleans a failed CR one millisecond past its grace period, with its volumes', async () => {
    const t = setup();
    const old = await t.addCr('failed', {
      failedAt: new Date(NOW.getTime() - 7 * DAY_MS - 1),
      preview: true,
    });
    t.labelAll(old.id);

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([{ crId: old.id, reason: 'failed_past_grace' }]);
    expect(t.docker.has('volume', `volume-${old.id}-${STACK}`)).toBe(false);
    expect(t.docker.objects.size).toBe(0);
    expect(await t.worktreeGone(old)).toBe(true);
  });

  it('keeps every failed CR when the grace is 0', async () => {
    const t = setup({ settings: { failedGraceDays: 0 } });
    const ancient = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - 900 * DAY_MS) });
    t.labelAll(ancient.id);
    const pass = await t.reaper.runPass();
    expect(pass.eligible).toEqual([]);
    expect(t.docker.objects.size).toBe(4);
  });

  it('keeps a cancelled CR within its grace period, and the one at exactly the boundary', async () => {
    const t = setup();
    const recent = await t.addCr('cancelled', { cancelledAt: NOW, preview: true });
    const boundary = await t.addCr('cancelled', {
      cancelledAt: new Date(NOW.getTime() - 7 * DAY_MS),
    });
    t.labelAll(recent.id);
    t.labelAll(boundary.id, STACK, 'b');

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([]);
    expect(t.docker.objects.size).toBe(8);
    expect(t.deployer.stops).toEqual([]);
    expect(await t.worktreeGone(recent)).toBe(false);
    expect(await t.worktreeGone(boundary)).toBe(false);
    expect(t.reader.workflowAsks).toEqual([]);
  });

  it('cleans a cancelled CR one millisecond past its grace: its preview, objects and worktree', async () => {
    const t = setup();
    const old = await t.addCr('cancelled', {
      cancelledAt: new Date(NOW.getTime() - 7 * DAY_MS - 1),
      preview: true,
    });
    t.labelAll(old.id);

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([{ crId: old.id, reason: 'cancelled_past_grace' }]);
    expect(t.deployer.stops[0]?.worktreePath).toBe(old.worktreePath);
    expect(t.docker.objects.size).toBe(0);
    expect(await t.worktreeGone(old)).toBe(true);
  });

  it('keeps every cancelled CR when the grace is 0, and a completed one still goes at once', async () => {
    const t = setup({ settings: { failedGraceDays: 0 } });
    const ancient = await t.addCr('cancelled', {
      cancelledAt: new Date(NOW.getTime() - 900 * DAY_MS),
    });
    const done = await t.addCr('completed');
    t.labelAll(ancient.id);
    t.labelAll(done.id, STACK, 'd');

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([{ crId: done.id, reason: 'ended' }]);
    expect(t.docker.objects.size).toBe(4);
    expect(await t.worktreeGone(ancient)).toBe(false);
    expect(await t.worktreeGone(done)).toBe(true);
  });

  it('cleans a force-killed CR: the row says implementation, Temporal says the workflow is closed', async () => {
    const t = setup();
    const killed = await t.addCr('implementation');
    const running = await t.addCr('implementation');
    const unsure = await t.addCr('plan_review');
    t.reader.workflows.set(killed.id, 'closed');
    t.reader.workflows.set(running.id, 'open');
    t.reader.workflows.set(unsure.id, 'unknown');
    t.labelAll(killed.id);
    t.labelAll(running.id, STACK, 'r');
    t.labelAll(unsure.id, STACK, 'u');

    const pass = await t.reaper.runPass();

    expect(pass.eligible).toEqual([{ crId: killed.id, reason: 'force_killed' }]);
    expect(await t.worktreeGone(killed)).toBe(true);
    expect(await t.worktreeGone(running)).toBe(false);
    expect(await t.worktreeGone(unsure)).toBe(false);
    expect(t.docker.objects.size).toBe(8);
  });

  it('with the reconcile off, never asks Temporal and leaves active CRs alone', async () => {
    const t = setup({ settings: { reconcileForceKilled: false } });
    const killed = await t.addCr('implementation');
    t.labelAll(killed.id);
    const pass = await t.reaper.runPass();
    expect(pass.eligible).toEqual([]);
    expect(t.reader.workflowAsks).toEqual([]);
    expect(await t.worktreeGone(killed)).toBe(false);
  });

  it("never touches another stack's labelled objects, even for a CR id of this database", async () => {
    const t = setup();
    const done = await t.addCr('completed');
    const theirs = t.labelAll(done.id, OTHER_STACK);
    const ours = t.labelAll(done.id);

    await t.reaper.runPass();

    for (const o of theirs) expect(t.docker.has(o.kind, o.id)).toBe(true);
    for (const o of ours) expect(t.docker.has(o.kind, o.id)).toBe(false);
  });

  it('the same (n, slug) on two stacks: only this stack’s objects and only a tree locked for it go', async () => {
    const t = setup();
    // Ours: CR-5 `login`, completed. Develop's CR-5 `login` is not in this database; its preview
    // has the same name and its worktree the same path shape.
    const ours = await t.addCr('completed', { crNumber: 5, slug: 'login', preview: true });
    const developsId = randomUUID();
    const developsObjects = t.labelAll(developsId, OTHER_STACK, 'rogo-preview-app-5');
    t.labelAll(ours.id, STACK, 'rogo-preview-app-5');
    // A second completed CR of ours whose worktree path a develop CR holds (locked for develop).
    const collided = await t.addCr('completed', { crNumber: 6, slug: 'login', preview: true });
    if (collided.worktreePath === null) throw new Error('no worktree');
    t.git.locks.set(collided.worktreePath, worktreeOwnerReason(OTHER_STACK, developsId));

    const pass = await t.reaper.runPass();

    for (const o of developsObjects) expect(t.docker.has(o.kind, o.id)).toBe(true);
    expect(await t.worktreeGone(ours)).toBe(true);
    expect(await t.worktreeGone(collided)).toBe(false);
    expect(pass.actions).toContainEqual(
      expect.objectContaining({
        crId: collided.id,
        target: 'worktree',
        outcome: 'kept',
        reason: 'not_owned',
      }),
    );
    // Its preview `stop` never ran from a tree this stack does not own.
    expect(t.deployer.stops.map((s) => s.worktreePath)).toEqual([ours.worktreePath]);
  });

  it('two repositories with the same name: only the eligible CR’s objects go, by id, never by name', async () => {
    const t = setup();
    const done = await t.addCr('completed', {
      repositoryId: randomUUID(),
      repoName: 'app',
      crNumber: 3,
    });
    const live = await t.addCr('implementation', {
      repositoryId: randomUUID(),
      repoName: 'app',
      crNumber: 3,
    });
    t.reader.workflows.set(live.id, 'open');
    const doneObjects = t.labelAll(done.id, STACK, 'rogo-preview-app-3');
    const liveObjects = t.labelAll(live.id, STACK, 'rogo-preview-app-3');

    await t.reaper.runPass();

    for (const o of doneObjects) expect(t.docker.has(o.kind, o.id)).toBe(false);
    for (const o of liveObjects) expect(t.docker.has(o.kind, o.id)).toBe(true);
  });

  it('never touches an object naming a CR this database does not have, nor one naming no CR', async () => {
    const t = setup();
    const stranger = randomUUID();
    const unknown = t.labelAll(stranger);
    const garbage = t.docker.add('container', { 'rogo.stack': STACK, 'rogo.cr-id': 'not-a-uuid' });
    const unowned = t.docker.add('container', { 'rogo.stack': STACK });
    const unlabelled = t.docker.add('image', {});

    const pass = await t.reaper.runPass();

    for (const o of [...unknown, garbage, unowned, unlabelled]) {
      expect(t.docker.has(o.kind, o.id)).toBe(true);
    }
    expect(pass.unknownCrIds.toSorted(byText)).toEqual([stranger, 'not-a-uuid'].toSorted(byText));
    expect(t.docker.removed).toEqual([]);
  });

  describe('developer worktrees', () => {
    const work = (over: {
      staged?: number;
      unstaged?: number;
      untracked?: number;
      unpushed?: number;
    }) => ({ state: 'read', staged: 0, unstaged: 0, untracked: 0, unpushed: 0, ...over }) as const;

    it.each([
      ['staged', work({ staged: 1 })],
      ['unstaged', work({ unstaged: 2 })],
      ['untracked', work({ untracked: 1 })],
      ['unpushed to origin', work({ unpushed: 1 })],
      ['unreadable', { state: 'unreadable', reason: 'git status failed' } as const],
    ])('keeps one with %s work', async (_label, localWork) => {
      const t = setup();
      const { done, devPath } = await withDev(t);
      t.git.localWork.set(devPath, localWork);

      const pass = await t.reaper.runPass();

      expect(await t.git.listDevWorktrees(done.repositoryId, done.id)).toEqual(['ann']);
      expect(pass.actions).toContainEqual(
        expect.objectContaining({ target: 'dev_worktree', ref: 'ann', outcome: 'kept' }),
      );
    });

    it('keeps one with commits not on the CR branch (the existing unpushed rule)', async () => {
      const t = setup();
      const { done, devPath } = await withDev(t);
      await t.git.writeFile(devPath, 'mine.txt', 'x');
      await t.git.commitAll(devPath, 'dev commit');
      t.git.localWork.set(devPath, work({})); // clean tree, nothing outside origin by its refs
      await t.reaper.runPass();
      expect(await t.git.listDevWorktrees(done.repositoryId, done.id)).toEqual(['ann']);
    });

    it('keeps one not locked for this stack and CR', async () => {
      const t = setup();
      const { done, devPath } = await withDev(t);
      t.git.locks.delete(devPath);
      await t.reaper.runPass();
      expect(await t.git.listDevWorktrees(done.repositoryId, done.id)).toEqual(['ann']);
    });

    it('removes a clean, pushed one locked for this CR', async () => {
      const t = setup();
      const { done } = await withDev(t);
      await t.reaper.runPass();
      expect(await t.git.listDevWorktrees(done.repositoryId, done.id)).toEqual([]);
      expect(await t.worktreeGone(done)).toBe(true);
    });
  });

  it("keeps a CR's own worktree that holds uncommitted work, while its Docker objects still go", async () => {
    const t = setup();
    const old = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - 30 * DAY_MS) });
    if (old.worktreePath === null) throw new Error('no worktree');
    await t.git.writeFile(old.worktreePath, 'half-done.ts', 'x');
    t.labelAll(old.id);

    const pass = await t.reaper.runPass();

    expect(await t.worktreeGone(old)).toBe(false);
    expect(t.docker.objects.size).toBe(0);
    expect(pass.actions).toContainEqual(
      expect.objectContaining({
        target: 'worktree',
        outcome: 'kept',
        reason: expect.stringContaining('1 untracked'),
      }),
    );
  });

  it('keeps a worktree whose recorded path is not the one git composes for the CR', async () => {
    const t = setup();
    const done = await t.addCr('completed');
    // The row names a tree that exists, but it is another CR's.
    const otherId = randomUUID();
    const other = await t.git.createWorktree(done.repositoryId, otherId, 'feature/other', 'main');
    t.reader.add({ ...done, worktreePath: other.path });

    const pass = await t.reaper.runPass();

    expect(await t.git.worktreeExists(done.repositoryId, otherId)).toBe(true);
    expect(pass.actions).toContainEqual(
      expect.objectContaining({ target: 'worktree', outcome: 'kept', reason: 'path_mismatch' }),
    );
  });

  it('runs one pass at a time: ticks during a slow pass are dropped', async () => {
    const t = setup();
    const done = await t.addCr('completed');
    t.labelAll(done.id);
    const gate = deferred();
    t.docker.beforeRemove = () => gate.promise;

    t.reaper.tick();
    t.reaper.tick();
    t.reaper.tick();
    await vi.waitFor(() => {
      expect(t.settingsRead).toHaveBeenCalledTimes(1);
    });
    gate.resolve();
    await t.reaper.settled();
    expect(t.settingsRead).toHaveBeenCalledTimes(1);
    expect(t.docker.objects.size).toBe(0);

    t.reaper.tick();
    await t.reaper.settled();
    expect(t.settingsRead).toHaveBeenCalledTimes(2);
  });

  it('isolates a refused removal: the rest of the pass goes on, and the next pass retries it', async () => {
    const t = setup();
    const a = await t.addCr('completed');
    const b = await t.addCr('cancelled', { cancelledAt: new Date(NOW.getTime() - 8 * DAY_MS) });
    t.labelAll(a.id);
    t.labelAll(b.id, STACK, 'b');
    const stuck = `container-${a.id}-${STACK}`;
    t.docker.failRemove.add(stuck);

    const first = await t.reaper.runPass();

    expect(first.actions).toContainEqual(
      expect.objectContaining({ crId: a.id, target: 'container', ref: stuck, outcome: 'failed' }),
    );
    expect(t.docker.has('container', stuck)).toBe(true);
    expect(t.docker.objects.size).toBe(1);
    expect(await t.worktreeGone(a)).toBe(true);
    expect(await t.worktreeGone(b)).toBe(true);
    expect(t.logger.warn).toHaveBeenCalledWith(expect.anything(), 'cr.reaper.failed');

    t.docker.failRemove.clear();
    await t.reaper.runPass();
    expect(t.docker.objects.size).toBe(0);
  });

  it('stops mid-pass: stop() waits for the removal in flight, and nothing after it runs', async () => {
    const t = setup();
    const a = await t.addCr('completed');
    const b = await t.addCr('completed');
    t.labelAll(a.id);
    t.labelAll(b.id, STACK, 'b');
    const gate = deferred();
    let inFlight = false;
    t.docker.beforeRemove = async () => {
      inFlight = true;
      await gate.promise;
      inFlight = false;
    };

    t.reaper.tick();
    await vi.waitFor(() => {
      expect(inFlight).toBe(true);
    });
    let stopped = false;
    const stopping = t.reaper.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    gate.resolve();
    await stopping;

    expect(inFlight).toBe(false);
    // The one removal in flight finished; nothing else was removed.
    expect(t.docker.removed).toHaveLength(1);
    expect(t.docker.objects.size).toBe(7);
    expect(await t.worktreeGone(a)).toBe(false);
    expect(await t.worktreeGone(b)).toBe(false);
    expect(t.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ interrupted: true }),
      'cr.reaper.pass',
    );
    // A stopped reaper starts no new pass.
    t.reaper.tick();
    await t.reaper.settled();
    expect(t.settingsRead).toHaveBeenCalledTimes(1);
  });

  it('report-only: logs every removal it would make and makes none', async () => {
    const t = setup({ settings: { mode: 'report-only' } });
    const done = await t.addCr('completed', { preview: true });
    const dev = await t.git.createDevWorktree(done.repositoryId, done.id, 'feature/cr-1', 'ann');
    t.labelAll(done.id);

    const pass = await t.reaper.runPass();

    expect(t.docker.objects.size).toBe(4);
    expect(t.deployer.stops).toEqual([]);
    expect(await t.worktreeGone(done)).toBe(false);
    expect(await t.git.listDevWorktrees(done.repositoryId, done.id)).toEqual(['ann']);
    expect(pass.actions.map((a) => [a.target, a.outcome])).toEqual([
      ['preview', 'would_remove'],
      ['container', 'would_remove'],
      ['volume', 'would_remove'],
      ['network', 'would_remove'],
      ['image', 'would_remove'],
      ['dev_worktree', 'would_remove'],
      ['worktree', 'would_remove'],
    ]);
    expect(dev.path).toContain('ann');
    expect(t.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ changeRequestId: done.id }),
      'cr.reaper.would_remove',
    );
  });

  it('skips quietly with no Docker daemon: nothing is touched, worktrees included', async () => {
    const t = setup();
    const done = await t.addCr('completed');
    t.docker.daemonUp = false;
    const pass = await t.reaper.runPass();
    expect(pass.skipped).toBe('no_docker');
    expect(await t.worktreeGone(done)).toBe(false);
    // Said once, not once a pass.
    await t.reaper.runPass();
    const said = t.logger.info.mock.calls.filter((c) => c[1] === 'cr.reaper.skipped.no_docker');
    expect(said).toHaveLength(1);
  });

  it("never runs as the stack 'unknown'", async () => {
    const t = setup({ stack: 'unknown' });
    const done = await t.addCr('completed');
    t.labelAll(done.id, 'unknown');
    t.reaper.start();
    await t.reaper.settled();
    expect(t.settingsRead).not.toHaveBeenCalled();
    expect(t.logger.info).toHaveBeenCalledWith(expect.anything(), 'cr.reaper.disabled');
    expect((await t.reaper.runPass()).skipped).toBe('unknown_stack');
    expect(t.docker.objects.size).toBe(4);
    await t.reaper.stop();
  });

  it('starts with a pass at boot and stops its timer', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.reaper.start();
      expect(t.settingsRead).toHaveBeenCalledTimes(1);
      await t.reaper.settled();
      await vi.advanceTimersByTimeAsync(3_600_000);
      await t.reaper.settled();
      expect(t.settingsRead).toHaveBeenCalledTimes(2);
      await t.reaper.stop();
      await vi.advanceTimersByTimeAsync(3_600_000 * 3);
      expect(t.settingsRead).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cleans the objects of an eligible CR even when its kind order was listed out of order', async () => {
    const t = setup();
    const done = await t.addCr('completed', { worktree: false });
    // Added image-first; removal is still containers first.
    const kinds: CrDockerKind[] = ['image', 'container'];
    for (const kind of kinds) {
      t.docker.add(kind, { 'rogo.stack': STACK, 'rogo.cr-id': done.id }, { id: `${kind}-x` });
    }
    await t.reaper.runPass();
    expect(t.order).toEqual(['container:container-x', 'image:image-x']);
  });

  describe('preview leases', () => {
    const pastDeadline = new Date(NOW.getTime() - LEASE_ATTEMPT_DEADLINE_MS - 1);

    it('a completed CR: the lease goes once its objects are removed, and the waiters are woken', async () => {
      const t = setup();
      const done = await t.addCr('completed', { preview: true });
      t.labelAll(done.id);
      await t.hold(done);
      await t.wait('cr-waiting');

      const pass = await t.reaper.runPass();

      expect(t.docker.objects.size).toBe(0);
      expect(t.leases.rows.has(done.id)).toBe(false);
      expect(t.inputs).toEqual([
        expect.objectContaining({
          changeRequestId: 'cr-waiting',
          action: { kind: 'preview_available' },
        }),
      ]);
      expect(leaseActions(pass)).toEqual([
        {
          crId: done.id,
          target: 'preview_lease',
          ref: 'held',
          outcome: 'removed',
          reason: 'preview_gone',
        },
      ]);
    });

    it('a completed CR whose worktree and objects are already gone still gives its lease back', async () => {
      const t = setup();
      const done = await t.addCr('completed', { worktree: false });
      await t.hold(done);

      await t.reaper.runPass();

      expect(t.leases.rows.has(done.id)).toBe(false);
    });

    it('a failed CR within its grace period keeps its lease, however old the attempt', async () => {
      const t = setup();
      const recent = await t.addCr('failed', {
        failedAt: new Date(NOW.getTime() - DAY_MS),
        preview: true,
      });
      await t.hold(recent, new Date(NOW.getTime() - 2 * DAY_MS));

      const pass = await t.reaper.runPass();

      expect(t.leases.rows.get(recent.id)?.state).toBe('held');
      expect(leaseActions(pass)).toEqual([]);
    });

    it('a failed CR past its grace period gives its lease back after its objects go', async () => {
      const t = setup();
      const old = await t.addCr('failed', {
        failedAt: new Date(NOW.getTime() - 7 * DAY_MS - 1),
        preview: true,
      });
      t.labelAll(old.id);
      await t.hold(old, new Date(NOW.getTime() - 8 * DAY_MS));

      await t.reaper.runPass();

      expect(t.docker.objects.size).toBe(0);
      expect(t.leases.rows.has(old.id)).toBe(false);
    });

    it('a stop that failed: kept while an object is left, released on the next pass that removes it', async () => {
      const t = setup();
      const done = await t.addCr('completed', { preview: true });
      t.labelAll(done.id);
      await t.hold(done);
      t.deployer.stopResult = (opts) => ({
        command: opts.command.join(' '),
        exitCode: 1,
        outputTail: 'compose down failed',
      });
      const stuck = `container-${done.id}-${STACK}`;
      t.docker.failRemove.add(stuck);

      const first = await t.reaper.runPass();

      expect(t.leases.rows.get(done.id)?.state).toBe('held');
      expect(leaseActions(first)).toEqual([
        expect.objectContaining({ outcome: 'kept', reason: 'objects_left: 1' }),
      ]);
      expect(t.inputs).toEqual([]);

      t.docker.failRemove.clear();
      const second = await t.reaper.runPass();

      expect(t.docker.objects.size).toBe(0);
      expect(t.leases.rows.has(done.id)).toBe(false);
      expect(leaseActions(second)).toEqual([
        expect.objectContaining({ outcome: 'removed', reason: 'preview_gone' }),
      ]);
    });

    it('a Docker listing error is never absence: the lease is kept', async () => {
      const t = setup();
      const done = await t.addCr('completed', { preview: true });
      t.labelAll(done.id);
      await t.hold(done);
      const realList = t.docker.list.bind(t.docker);
      t.docker.list = (kind, labels) =>
        kind === 'volume' && labels['rogo.cr-id'] === done.id
          ? Promise.reject(new Error('docker volume ls: timed out'))
          : realList(kind, labels);

      const pass = await t.reaper.runPass();

      expect(t.leases.rows.get(done.id)?.state).toBe('held');
      expect(leaseActions(pass)).toEqual([
        expect.objectContaining({ outcome: 'kept', reason: 'docker_unlisted' }),
      ]);
    });

    it('report-only says it would release the lease and releases none', async () => {
      const t = setup({ settings: { mode: 'report-only' } });
      const done = await t.addCr('completed', { preview: true });
      await t.hold(done);
      const running = await t.addRunning('final_review');
      await t.hold(running, pastDeadline);

      const pass = await t.reaper.runPass();

      expect(t.leases.rows.size).toBe(2);
      expect(leaseActions(pass).map((a) => [a.crId, a.outcome])).toEqual(
        expect.arrayContaining([
          [done.id, 'would_remove'],
          [running.id, 'would_remove'],
        ]),
      );
      expect(t.inputs).toEqual([]);
    });

    describe('the reconcile', () => {
      it('an active CR with no containers past the attempt deadline gives its lease back', async () => {
        const t = setup();
        const cr = await t.addRunning('final_review', { preview: true });
        await t.hold(cr, pastDeadline);
        // A volume left over does not keep it: the rule asks for containers.
        t.docker.add('volume', { 'rogo.stack': STACK, 'rogo.cr-id': cr.id });

        const pass = await t.reaper.runPass();

        expect(t.leases.rows.has(cr.id)).toBe(false);
        expect(leaseActions(pass)).toEqual([
          expect.objectContaining({
            crId: cr.id,
            outcome: 'removed',
            reason: 'no_containers_past_attempt_deadline',
          }),
        ]);
      });

      it('matches containers by the exact CR id, never a name prefix: CR-4 goes, CR-42 stays', async () => {
        const t = setup();
        const cr4 = await t.addRunning('final_review', { crNumber: 4 });
        const cr42 = await t.addRunning('final_review', { crNumber: 42 });
        await t.hold(cr4, pastDeadline);
        await t.hold(cr42, pastDeadline);
        t.docker.add(
          'container',
          { 'rogo.stack': STACK, 'rogo.cr-id': cr42.id, 'rogo.cr': '42' },
          { name: 'rogo-preview-app-42' },
        );
        // CR-4's own name on another stack's container, and a container naming CR-4
        // without its id: neither is CR-4's preview here.
        t.docker.add(
          'container',
          { 'rogo.stack': OTHER_STACK, 'rogo.cr-id': cr4.id, 'rogo.cr': '4' },
          { name: 'rogo-preview-app-4' },
        );
        t.docker.add(
          'container',
          { 'rogo.stack': STACK, 'rogo.cr': '4' },
          { name: 'rogo-preview-app-4' },
        );

        await t.reaper.runPass();

        expect(t.leases.rows.has(cr4.id)).toBe(false);
        expect(t.leases.rows.get(cr42.id)?.state).toBe('held');
      });

      it('a lease mid-build (attempt younger than the deadline) is kept', async () => {
        const t = setup();
        const cr = await t.addRunning('final_review');
        await t.hold(cr, new Date(NOW.getTime() - LEASE_ATTEMPT_DEADLINE_MS));

        const pass = await t.reaper.runPass();

        expect(t.leases.rows.get(cr.id)?.state).toBe('held');
        expect(leaseActions(pass)).toEqual([]);
      });

      it('an old lease re-acquired for a rebuild is kept: the attempt, not the acquisition, is aged', async () => {
        const t = setup();
        const cr = await t.addRunning('final_review');
        await t.hold(cr, new Date(NOW.getTime() - 3 * DAY_MS));
        // A redo runs `preview_deploy` again five minutes ago.
        await t.hold(cr, new Date(NOW.getTime() - 5 * 60_000));
        expect(t.leases.rows.get(cr.id)?.acquiredAt).toEqual(new Date(NOW.getTime() - 3 * DAY_MS));

        await t.reaper.runPass();

        expect(t.leases.rows.get(cr.id)?.state).toBe('held');
      });

      it('a running preview past the deadline keeps its lease', async () => {
        const t = setup();
        const cr = await t.addRunning('final_review');
        await t.hold(cr, new Date(NOW.getTime() - 3 * DAY_MS));
        t.docker.add('container', { 'rogo.stack': STACK, 'rogo.cr-id': cr.id });

        await t.reaper.runPass();

        expect(t.leases.rows.get(cr.id)?.state).toBe('held');
      });

      it('a Docker listing error keeps a held lease past the deadline', async () => {
        const t = setup();
        const cr = await t.addRunning('final_review');
        await t.hold(cr, pastDeadline);
        const realList = t.docker.list.bind(t.docker);
        t.docker.list = (kind, labels) =>
          labels['rogo.cr-id'] === cr.id
            ? Promise.reject(new Error('docker ps: timed out'))
            : realList(kind, labels);

        const pass = await t.reaper.runPass();

        expect(t.leases.rows.get(cr.id)?.state).toBe('held');
        expect(leaseActions(pass)).toEqual([
          expect.objectContaining({ outcome: 'kept', reason: 'docker_unlisted' }),
        ]);
      });

      it('a stale waiter goes: a CR moved off preview_deploy or ended; one still waiting there stays', async () => {
        const t = setup();
        const movedBack = await t.addRunning('implementation');
        const paused = await t.addRunning('paused');
        const recentFail = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - DAY_MS) });
        const cancelled = await t.addCr('cancelled', { worktree: false });
        const stillWaiting = await t.addRunning('final_review');
        for (const cr of [movedBack, paused, recentFail, cancelled, stillWaiting]) await t.wait(cr);

        await t.reaper.runPass();

        expect([...t.leases.rows.keys()]).toEqual([stillWaiting.id]);
        // Every release goes through releasePreviewLease, so the one still waiting is woken.
        expect(t.inputs.filter((s) => s.changeRequestId === stillWaiting.id)).toHaveLength(4);
      });

      it('never releases a held lease of a failed CR for being terminal', async () => {
        const t = setup({ settings: { failedGraceDays: 0 } });
        const failed = await t.addCr('failed', { failedAt: new Date(NOW.getTime() - 30 * DAY_MS) });
        await t.hold(failed, new Date(NOW.getTime() - 30 * DAY_MS));

        await t.reaper.runPass();

        expect(t.leases.rows.get(failed.id)?.state).toBe('held');
      });
    });
  });
});

describe('retention before reaping a worktree', () => {
  it('keeps the owned tree when document capture fails and records that failure', async () => {
    const t = setup();
    const cr = await t.addCr('completed');
    t.documents.capture.mockRejectedValueOnce(new Error('document store down'));
    const pass = await t.reaper.runPass();
    expect(await t.worktreeGone(cr)).toBe(false);
    expect(pass.actions).toContainEqual(
      expect.objectContaining({
        crId: cr.id,
        target: 'worktree',
        outcome: 'failed',
        reason: 'document store down',
      }),
    );
  });
});
