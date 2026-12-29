// `prepareRedo` over the real SimpleGitService in temp dirs (a bare origin, Rogo's clone and the
// CR's worktree): only what real git has to show — untracked files cleaned by the reset, the forced
// push landing on origin, a merge commit's parents and files, a conflict aborted with a clean tree,
// origin moved by someone else, and a restart's push lease taken by the run's next plain push and
// honoured by a sync. Every decision `prepareRedo` makes — the reset point, run scoping, the stamps
// and their retries, the logs — is `test/unit/change-requests/prepare-redo.spec.ts`, on the fake.
/* eslint-disable security/detect-non-literal-fs-filename */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { blockingRedo } from '../../src/change-requests/core/pipeline/redo/applied.js';
import {
  type PrepareRedoDeps,
  prepareRedo,
  redoRef,
} from '../../src/change-requests/core/pipeline/redo/prepare-redo.js';
import { FakeRequestFiles } from '../../src/change-requests/core/ports/__fakes__/FakeRequestFiles.js';
import type { RedoRequest } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  registerRequestFiles,
  resetRequestFiles,
} from '../../src/change-requests/core/ports/RequestFiles.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../src/platform/core/ports/FrozenSettings.port.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { pushLeaseRef } from '../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { KEYS, record, recordedDefinition } from '../_helpers/redo.js';
import { TestRedoRequests } from '../_helpers/store-records.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const CR_KEY = 'cr-7-redo';
const BRANCH = 'rogo/cr-7-redo';
const SAFE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };

// Whether `sha` is on `ref` in `repo` (`ref` itself or one of its ancestors).
async function holds(repo: string, ref: string, sha: string): Promise<boolean> {
  const base = await simpleGit(repo, SAFE).raw(['merge-base', sha, ref]);
  return base.trim() === sha;
}

describe('prepareRedo (real git, temp dirs)', { timeout: 90_000 }, () => {
  let scratch: string[];
  let seed: string;
  let originBare: string;
  let svc: SimpleGitService;
  let wt: string;
  let records: ActivityRecordRow[];
  let superseded: number;
  let baseShas: string[];
  let clock: number;
  // The CR's current run (activity-data-model 5.1); null: no run history, every record counts.
  let currentRunId: string | null;

  const cr = {
    id: CR_ID,
    repositoryId: REPO_ID,
    crNumber: 7,
    slug: 'redo',
    featureBranchName: BRANCH,
    targetBranch: 'main',
  } as ChangeRequest;

  function deps(requests: TestRedoRequests): PrepareRedoDeps {
    return {
      requests,
      git: svc,
      folder: {
        materialize: async ({ worktreePath }) => {
          for (const [rel, content] of documents) await svc.writeFile(worktreePath, rel, content);
          return [...documents.keys()];
        },
      },
      phases: {
        applyRedoEffects: () =>
          Promise.reject(new Error('legacy git fixture has no canonical effects')),
        findById: (id) =>
          Promise.resolve({
            id,
            changeRequestId: CR_ID,
            phaseNumber: Number(id.split('-')[1]),
            phaseName: id,
            status: 'in_progress',
            description: null,
            commitSha: null,
          }),
        supersedeAll: () => {
          superseded += 1;
          return Promise.resolve();
        },
      },
      changeRequests: {
        findById: () => Promise.resolve(cr),
        readDefinition: () => Promise.resolve(recordedDefinition()),
        recordBaseSha: (_id, sha) => {
          baseShas.push(sha);
          return Promise.resolve();
        },
      },
      repositories: {
        findById: (id) => Promise.resolve({ id, repoUrl: originBare } as never),
      },
      records: { listForChangeRequest: () => Promise.resolve(records) },
      runs: {
        currentRun: () =>
          Promise.resolve(currentRunId === null ? null : ({ id: currentRunId } as never)),
        runs: () => Promise.resolve([]),
      },
      crChanges: { bump: () => Promise.resolve(1) },
    };
  }

  // Now, in order: records made before a prepare are older than its `appliedAt`, and records
  // made after it are newer.
  function now(): Date {
    clock = Math.max(clock + 1, Date.now() + 1);
    return new Date(clock);
  }

  async function head(): Promise<string> {
    const sha = await svc.worktreeHead(REPO_ID, CR_ID);
    if (sha === null) throw new Error('no worktree head');
    return sha;
  }

  async function originBranch(): Promise<string> {
    return (await simpleGit(originBare, SAFE).revparse([BRANCH])).trim();
  }

  // One step as the executor runs it: the record with the head it starts from, then its
  // commits, then the push. Returns the head it started from.
  async function step(
    stepKey: string,
    files: Record<string, string>[],
    over: Partial<ActivityRecordRow> = {},
    push = true,
  ): Promise<string> {
    const startedFrom = await head();
    const at = now();
    records.push(
      record(`r-${String(records.length + 1)}`, stepKey, 0, {
        headAtStart: startedFrom,
        createdAt: at,
        startedAt: at,
        ...over,
      }),
    );
    for (const commit of files) {
      for (const [rel, content] of Object.entries(commit)) await svc.writeFile(wt, rel, content);
      await svc.commitAll(wt, `rogo: ${stepKey}`);
    }
    if (push) await svc.pushBranch(REPO_ID, originBare, BRANCH);
    return startedFrom;
  }

  // The change request's folder, where the start writes its brief and intake documents.
  const FOLDER = crDocsDirRel(7, 'redo');
  const BRIEF = '# Redo\n\nThe brief.\n';

  const documents = new Map<string, string>();

  async function start(): Promise<string> {
    documents.set(`${FOLDER}/requirements.md`, BRIEF);
    documents.set(`${FOLDER}/assessment/intake.md`, 'what intake found\n');
    for (const [rel, content] of documents) await svc.writeFile(wt, rel, content);
    const sha = await head();
    const at = now();
    records.push(
      record('r-intake', 'request-intake/cycle-1', 0, {
        activityType: 'request_intake',
        deliveredSha: sha,
        createdAt: at,
        startedAt: at,
      }),
    );
    return sha;
  }

  async function ask(
    requests: TestRedoRequests,
    over: { stepIndex: number; phaseId?: string; updateBase?: boolean },
  ): Promise<RedoRequest> {
    return requests.create({
      changeRequestId: CR_ID,
      stepIndex: over.stepIndex,
      phaseId: over.phaseId ?? null,
      stepKey: '',
      label: '',
      instructions: null,
      updateBase: over.updateBase === true,
      replaces: {},
      requestedBy: 'tester',
    });
  }

  async function prepare(
    requests: TestRedoRequests,
    stepIndex: number,
    phaseId: string | null = null,
  ) {
    const result = await prepareRedo(
      { changeRequestId: CR_ID, stepIndex, phaseId },
      deps(requests),
    );
    clock = Math.max(clock, Date.now());
    return result;
  }

  // Someone lands a commit on origin's main after the CR branched.
  async function advanceMain(rel: string, content: string): Promise<string> {
    const g = simpleGit(seed);
    await writeFile(path.join(seed, rel), content);
    await g.add('.');
    await g.commit(`main: ${rel}`);
    await g.push(originBare, 'main');
    return (await g.revparse(['HEAD'])).trim();
  }

  // Design → design review → planning → plan → plan review, each committing as it does.
  async function throughPlanReview(): Promise<Record<string, string>> {
    const triage = await step(KEYS.triage, [{ 'cr/triage.json': '{}' }]);
    // A user_session design: its instructions, then the person's result.
    const design = await step(KEYS.design, [
      { 'cr/steps/design/instructions.md': 'brief' },
      { 'cr/design/design.md': 'v1', 'src/design-sketch.ts': 'x' },
    ]);
    const review = await step(KEYS.designReview(1), [{ 'cr/steps/review/result.json': 'ok' }]);
    await step(KEYS.detailedDesign, [{ 'cr/design/detailed-design.md': 'files' }]);
    const plan = await step(KEYS.plan, [{ 'cr/plan.yaml': 'phases: 2' }]);
    const planReview = await step(KEYS.planReview(1), [{ 'cr/steps/pr/result.json': 'ok' }]);
    return { triage, design, review, plan, planReview };
  }

  beforeEach(async () => {
    documents.clear();
    registerFrozenSettings(new FakeFrozenSettings());
    registerRequestFiles(new FakeRequestFiles());
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-redo-source-'));
    seed = await mkdtemp(path.join(tmpdir(), 'rogo-redo-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-redo-origin-'));
    originBare = path.join(originDir, 'origin.git');
    scratch = [sourceRoot, seed, originDir];
    records = [];
    currentRunId = null;
    superseded = 0;
    baseShas = [];
    clock = Date.now() - 3_600_000;

    const g = simpleGit(seed);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'someone@example.com');
    await g.addConfig('user.name', 'Someone');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await g.add('.');
    await g.commit('init');
    await simpleGit().clone(seed, originBare, ['--bare']);

    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve(CR_KEY),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
    wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'main')).path;
    await svc.pushBranch(REPO_ID, originBare, BRANCH);
  });

  afterEach(async () => {
    resetFrozenSettings();
    resetRequestFiles();
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('a design run in a user_session with several commits: back to where the design started', async () => {
    const heads = await throughPlanReview();
    const before = await head();
    // An untracked file a step left behind must not reach the next whole-tree commit.
    await writeFile(path.join(wt, 'src', 'leftover.ts'), 'stale\n');
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });

    expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

    expect(await head()).toBe(heads['design']);
    expect(await originBranch()).toBe(heads['design']);
    expect(existsSync(path.join(wt, 'src', 'leftover.ts'))).toBe(false);
    expect(existsSync(path.join(wt, 'src', 'design-sketch.ts'))).toBe(false);
    expect(await svc.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
    expect(await requests.findById(asked.id)).toMatchObject({
      headBefore: before,
      resetTo: heads['design'],
      outcome: 'applied',
      appliedAt: expect.any(Date),
      phasesSupersededAt: expect.any(Date),
    });
    expect(superseded).toBe(1);
  });

  it('updates from main with a merge commit, and a second redo returns to the merge', async () => {
    const heads = await throughPlanReview();
    const mainTip = await advanceMain('MAIN.md', 'landed on main\n');
    const requests = new TestRedoRequests();
    const first = await ask(requests, { stepIndex: 2, updateBase: true });

    await prepare(requests, 2);

    const merge = await head();
    const parents = (await simpleGit(wt, SAFE).raw(['rev-list', '--parents', '-n', '1', merge]))
      .trim()
      .split(' ');
    expect(parents.slice(1)).toEqual([heads['design'], mainTip]);
    expect(await originBranch()).toBe(merge);
    expect(baseShas).toEqual([mainTip]);
    expect(await requests.findById(first.id)).toMatchObject({
      resetTo: heads['design'],
      baseAfter: mainTip,
      outcome: 'applied',
    });

    // The design runs again, from the merge, then its review.
    const redone = await step(KEYS.design, [{ 'cr/design/design.md': 'v2' }]);
    expect(redone).toBe(merge);
    await step(KEYS.designReview(1), [{ 'cr/steps/review/result.json': 'ok again' }]);

    await ask(requests, { stepIndex: 2 });
    await prepare(requests, 2);
    expect(await head()).toBe(merge);
    expect(existsSync(path.join(wt, 'MAIN.md'))).toBe(true);
  });

  it('an update from main that conflicts: recorded with its files, the branch left at the reset point', async () => {
    // The triage, before the design, changed the file main changes too.
    await step(KEYS.triage, [{ 'README.md': 'the change request’s readme\n' }]);
    const designHead = await step(KEYS.design, [{ 'cr/design/design.md': 'v1' }]);
    const mainTip = await advanceMain('README.md', 'main’s readme\n');
    // The preview's answer, off the clone once it has fetched main: no checkout touched.
    await svc.ensureBareClone(REPO_ID, originBare);
    expect(await svc.mergeCheck(REPO_ID, designHead, mainTip)).toEqual({
      clean: false,
      conflicts: ['README.md'],
    });
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2, updateBase: true });

    expect((await prepare(requests, 2)).outcome).toBe('update_conflicted');

    expect(await head()).toBe(designHead);
    expect(await originBranch()).toBe(designHead);
    const status = await simpleGit(wt, SAFE).raw(['status', '--porcelain']);
    expect(status.trim()).toBe('');
    expect(existsSync(path.join(wt, '.git', 'MERGE_HEAD'))).toBe(false);
    const row = await requests.findById(asked.id);
    expect(row).toMatchObject({
      outcome: 'update_conflicted',
      conflict: ['README.md'],
      appliedAt: null,
      baseAfter: null,
    });
    expect(blockingRedo(await requests.list(CR_ID))?.id).toBe(asked.id);
    // Asked again (a retry), it does nothing more.
    expect((await prepare(requests, 2)).outcome).toBe('update_conflicted');
    expect(await head()).toBe(designHead);
  });

  it('refuses the forced push when the branch moved on origin, and records why', async () => {
    const heads = await throughPlanReview();
    // Someone else pushes to the change request's branch.
    const other = await mkdtemp(path.join(tmpdir(), 'rogo-redo-other-'));
    scratch.push(other);
    const og = simpleGit(other);
    await simpleGit().clone(originBare, other, ['--branch', BRANCH]);
    await og.addConfig('user.email', 'someone@example.com');
    await og.addConfig('user.name', 'Someone');
    await writeFile(path.join(other, 'THEIRS.md'), 'pushed by hand\n');
    await og.add('.');
    await og.commit('by hand');
    await og.push('origin', BRANCH);
    const theirs = await originBranch();
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });

    const before = await head();

    expect((await prepare(requests, 2)).outcome).toBe('failed');

    expect(await originBranch()).toBe(theirs);
    const row = await requests.findById(asked.id);
    expect(row?.reason).toContain('the reset could not be pushed');
    // The commit that is not the change request's is named.
    expect(row?.reason).toContain(theirs.slice(0, 12));
    expect(row?.reason).toContain('someone else pushed to it');
    expect(row?.headBefore).toBe(before);
    expect(row?.resetTo).toBeNull();
    expect(row?.appliedAt).toBeNull();
    expect(blockingRedo(await requests.list(CR_ID))?.id).toBe(asked.id);
    // push-failure-and-redo-recovery 2.3: refused, nothing moved — the worktree is where it was.
    expect(await head()).toBe(before);
    expect(heads['design']).not.toBe(before);
  });

  describe('from the first step: it starts over on the latest target branch', () => {
    // The definition's first step, design triage (`recordedDefinition`).
    const FIRST = 1;

    it('after main gains a commit, the worktree starts at main’s head with it, the brief carried, the base recorded, nothing pushed', async () => {
      await start();
      await throughPlanReview();
      const before = await head();
      const mainTip = await advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      const asked = await ask(requests, { stepIndex: FIRST });

      expect(await prepare(requests, FIRST)).toEqual({ outcome: 'applied', number: 1 });

      expect(await head()).toBe(mainTip);
      expect(await readFile(path.join(wt, FOLDER, 'requirements.md'), 'utf8')).toBe(BRIEF);
      expect(existsSync(path.join(wt, 'MAIN.md'))).toBe(true);
      expect(await svc.readCommittedFile(wt, `${FOLDER}/requirements.md`)).toBeNull();
      expect(existsSync(path.join(wt, FOLDER, 'assessment', 'intake.md'))).toBe(true);
      // Everything the run made is gone from the branch, and kept under the redo's ref.
      expect(existsSync(path.join(wt, 'cr', 'design', 'design.md'))).toBe(false);
      expect(existsSync(path.join(wt, 'src', 'design-sketch.ts'))).toBe(false);
      expect(await svc.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
      // The base recorded, on the change request and the request.
      expect(baseShas).toEqual([mainTip]);
      expect(await requests.findById(asked.id)).toMatchObject({
        headBefore: before,
        resetTo: mainTip,
        baseAfter: mainTip,
        outcome: 'applied',
        appliedAt: expect.any(Date),
        phasesSupersededAt: expect.any(Date),
      });
      // Nothing pushed: origin keeps the old head, which is the branch's push lease.
      expect(await originBranch()).toBe(before);
      expect(await svc.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBe(before);
    });

    it('the run’s first commit pushes it, forced over the kept head; until then origin is not synced back', async () => {
      await start();
      await throughPlanReview();
      const before = await head();
      await advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });
      await prepare(requests, FIRST);
      const restarted = await head();

      // A sync from origin while the lease is held would undo the restart: it does nothing.
      expect(await svc.syncFromOrigin(REPO_ID, originBare, CR_ID, BRANCH)).toEqual({
        updated: false,
        sha: restarted,
      });

      // The triage runs again and commits; its plain push takes the lease.
      await step(KEYS.triage, [{ 'cr/triage.json': '{"again":true}' }]);
      const after = await head();
      expect(await originBranch()).toBe(after);
      expect(await holds(originBare, BRANCH, before)).toBe(false);
      expect(await holds(originBare, BRANCH, restarted)).toBe(true);
      expect(await svc.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBeNull();
      // The next push is a plain one again.
      await step(KEYS.design, [{ 'cr/design/design.md': 'v2' }]);
      expect(await originBranch()).toBe(await head());
    });

    it('a lease left over once its push landed: the next push fast-forwards origin and clears it', async () => {
      await start();
      await throughPlanReview();
      const before = await head();
      await advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });
      await prepare(requests, FIRST);
      await step(KEYS.triage, [{ 'cr/triage.json': '{}' }]);
      // A worker that died between the forced push and clearing its lease.
      await svc.keepRef(REPO_ID, pushLeaseRef(BRANCH), before);

      await step(KEYS.design, [{ 'cr/design/design.md': 'v2' }]);

      expect(await originBranch()).toBe(await head());
      expect(await svc.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBeNull();
    });
  });
});
