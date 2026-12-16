import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
} from '../_helpers/cr-state-controls.js';
// The redo preview's answer about the CR's target branch, as it is
// (_plans/merge-conflict-with-main.md 0.2): how many commits the target is ahead of the point the
// redo returns to, whether it merges there cleanly and which files conflict, a failed fetch read
// as the clone stands, a missing ref answering `clean: null`; the dialog's read fetches and the
// redo's own read never does; and the point compared is the reset point, else the head. A redo
// from the first step starts over at the target's head, and says so
// (_plans/conversation-windows-and-detail-level.md 6.4). Through the routes, over the harness's
// fake git with the reads this answer takes scripted.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getGitService,
  type IGitService,
  type MergeCheck,
  registerGitService,
} from '../../src/shared/core/ports/GitService.port.js';

import { currentRunId, finishStepsBefore, KEYS, record } from '../_helpers/redo.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

interface Script {
  head: string | null;
  // origin's tip of the target branch; null: no such ref.
  target: string | null;
  ahead: number;
  check: MergeCheck;
  fetch: 'ok' | 'fails';
  // Whether a recorded head is an ancestor of the head (`mergeBase`).
  ancestor: boolean;
  // A merge check from one commit in particular (`ours`), else `check`.
  checkFrom?: Record<string, MergeCheck>;
  // How many commits the redo drops (`logRange(<reset point>, <head>)`).
  dropped?: number;
}

const CLEAN: Script = {
  head: 'h-now',
  target: 't-1',
  ahead: 3,
  check: { clean: true },
  fetch: 'ok',
  ancestor: true,
};

// The harness's fake git with these reads scripted; every one of them logged.
function scriptGit(script: Script, log: string[]): void {
  const git = getGitService();
  const scripted: Partial<IGitService> = {
    ensureBareClone: () => {
      log.push('fetch');
      return script.fetch === 'ok' ? Promise.resolve() : Promise.reject(new Error('offline'));
    },
    worktreeHead: () => Promise.resolve(script.head),
    headSha: (repoId, branch) =>
      branch.startsWith('origin/') ? Promise.resolve(script.target) : git.headSha(repoId, branch),
    logRange: (_repoId, from, to) => {
      log.push(`logRange ${from}..${to}`);
      if (to === script.target) return Promise.resolve({ count: script.ahead, commits: [] });
      return Promise.resolve({
        count: to === script.head ? (script.dropped ?? 0) : 0,
        commits: [],
      });
    },
    mergeCheck: (_repoId, ours, theirs) => {
      log.push(`mergeCheck ${ours} ${theirs}`);
      return Promise.resolve(
        new Map(Object.entries(script.checkFrom ?? {})).get(ours) ?? script.check,
      );
    },
    mergeBase: (_repoId, a) => Promise.resolve(script.ancestor ? a : null),
  };
  registerGitService(
    new Proxy(git, {
      get(target, prop, receiver) {
        const own = scripted[prop as keyof IGitService];
        return own ?? (Reflect.get(target, prop, receiver) as unknown);
      },
    }),
  );
}

async function startedCr(harness: TestHarness): Promise<string> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'redo me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  const cr = harness.store.changeRequests.get(id);
  if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'plan_review' });
  installStoredCrFixture(harness.store, id);
  finishStepsBefore(harness.store, id);
  harness.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status: 'plan_review',
    definitionHash: harness.store.crDefinitions.get(id)?.hash,
  });
  return id;
}

// The design's run, started from `head`: the reset point of a redo of the design.
function designRanFrom(harness: TestHarness, id: string, head: string): void {
  const row = record('r-design', KEYS.design, 2, { changeRequestId: id, headAtStart: head });
  harness.store.activityRecords.set(row.id, row);
}

async function previewBase(harness: TestHarness, id: string) {
  const res = await request(harness.app)
    .get(`/api/change-requests/${id}/redo/preview`)
    .query({ activityType: 'solution_architect' })
    .set(auth);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.branch as {
    head: string | null;
    resetTo: string | null;
    base: {
      branch: string;
      sha: string | null;
      ahead: number;
      clean: boolean | null;
      conflicts: string[];
      headClean?: boolean | null;
    };
  };
}

describe('the redo preview’s answer about the target branch (merge-conflict-with-main 0.2)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('names how far the target is ahead and that it merges cleanly', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit(CLEAN, log);

    const branch = await previewBase(harness, id);

    expect(branch.base).toEqual({
      branch: 'develop',
      sha: 't-1',
      ahead: 3,
      clean: true,
      conflicts: [],
    });
    expect(log).toEqual(['fetch', 'logRange h-now..t-1', 'mergeCheck h-now t-1']);
  });

  it('from the first step: starts over at the target’s head, and says so; a later step does not', async () => {
    const id = await startedCr(harness);
    scriptGit(CLEAN, []);

    const res = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'design_triage' })
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(res.body.data.branch).toMatchObject({
      head: 'h-now',
      startsOver: true,
      resetTo: 't-1',
      notReset: null,
      base: { branch: 'develop', sha: 't-1', ahead: 3 },
    });
    expect(await previewBase(harness, id)).toMatchObject({ startsOver: false });
  });

  it('names the files a merge of the target conflicts in', async () => {
    const id = await startedCr(harness);
    scriptGit({ ...CLEAN, check: { clean: false, conflicts: ['src/a.ts', 'README.md'] } }, []);

    const branch = await previewBase(harness, id);

    expect(branch.base).toMatchObject({
      sha: 't-1',
      ahead: 3,
      clean: false,
      conflicts: ['src/a.ts', 'README.md'],
    });
  });

  // CR-21 (_plans/next-actions.md 4.7): a person's merge settled the conflicts on the branch; the
  // redo resets past it and meets them again. The preview says both — never the redo's conflicts
  // as the branch's.
  it('a merge the redo drops settled the conflicts: the branch as it is merges cleanly', async () => {
    const id = await startedCr(harness);
    designRanFrom(harness, id, 'h-design');
    scriptGit(
      {
        ...CLEAN,
        dropped: 45,
        check: { clean: false, conflicts: ['src/picker.ts', 'src/a.ts', 'README.md'] },
        checkFrom: { 'h-now': { clean: true } },
      },
      [],
    );

    const branch = await previewBase(harness, id);

    expect(branch.resetTo).toBe('h-design');
    expect(branch.base).toMatchObject({
      clean: false,
      conflicts: ['src/picker.ts', 'src/a.ts', 'README.md'],
      headClean: true,
    });
  });

  it('nothing dropped: the branch is not checked twice', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit({ ...CLEAN, check: { clean: false, conflicts: ['src/a.ts'] } }, log);
    const branch = await previewBase(harness, id);
    expect(branch.base.headClean).toBeUndefined();
    expect(log.filter((line) => line.startsWith('mergeCheck'))).toHaveLength(1);
  });

  it('nothing ahead: clean, and no merge is tried', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit({ ...CLEAN, ahead: 0 }, log);

    const branch = await previewBase(harness, id);

    expect(branch.base).toMatchObject({ ahead: 0, clean: true, conflicts: [] });
    expect(log.filter((l) => l.startsWith('mergeCheck'))).toEqual([]);
  });

  it('a fetch that fails is read as the clone stands', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit({ ...CLEAN, fetch: 'fails' }, log);

    const branch = await previewBase(harness, id);

    expect(log[0]).toBe('fetch');
    expect(branch.base).toMatchObject({ sha: 't-1', ahead: 3, clean: true });
  });

  it('no target ref: `clean: null`, nothing ahead, nothing compared', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit({ ...CLEAN, target: null }, log);
    expect((await previewBase(harness, id)).base).toEqual({
      branch: 'develop',
      sha: null,
      ahead: 0,
      clean: null,
      conflicts: [],
    });
    expect(log.filter((l) => !l.startsWith('fetch'))).toEqual([]);
  });

  // No head is no worktree: the redo refuses it (`redoFrom`, NO_WORKTREE), so the preview does too.
  it('no head: refused NO_WORKTREE, as the redo would be, nothing compared', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit({ ...CLEAN, head: null }, log);
    const res = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('NO_WORKTREE');
    expect(log).toEqual([]);
  });

  it('compares from the reset point when the redo returns to one, else from the head', async () => {
    const id = await startedCr(harness);
    designRanFrom(harness, id, 'h-design');
    const log: string[] = [];
    scriptGit(CLEAN, log);

    const reset = await previewBase(harness, id);
    expect(reset).toMatchObject({ head: 'h-now', resetTo: 'h-design' });
    expect(log).toContain('logRange h-design..t-1');
    expect(log).toContain('mergeCheck h-design t-1');

    // The recorded head is gone from the branch: no reset, the head is compared.
    log.length = 0;
    scriptGit({ ...CLEAN, ancestor: false }, log);
    const unreset = await previewBase(harness, id);
    expect(unreset).toMatchObject({ head: 'h-now', resetTo: null });
    expect(log).toContain('logRange h-now..t-1');
    expect(log).toContain('mergeCheck h-now t-1');
  });

  it('the redo’s own read never fetches: only the dialog’s does', async () => {
    const id = await startedCr(harness);
    const log: string[] = [];
    scriptGit(CLEAN, log);

    const res = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({ activityType: 'solution_architect', expectedRunId: currentRunId(harness.store, id) });

    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(log).not.toContain('fetch');
    expect(log).toContain('mergeCheck h-now t-1');
  });
});
