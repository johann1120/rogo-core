// `prepareRedo`'s own decisions (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a
// "Prepared once") over the in-memory git fake: the reset point for a design run with several
// commits, a gate, the implementation and a phase step; the current run's records only; the old
// head kept once; the lease read from origin and a redo stopped when someone else pushed; each part
// run twice doing its work once; a redo from the first step — a restart — starting over on the
// target branch's head with its brief carried and nothing pushed
// (_plans/conversation-windows-and-detail-level.md Phase 6). What only real git can show — the
// clean of untracked files, a merge commit's parents and files, a conflict aborted, a lease taken
// by the next plain push — is `test/integration/prepare-redo.int.spec.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { blockingRedo } from '../../../src/change-requests/core/pipeline/redo/applied.js';
import { StaleRedoPhaseEffectsError } from '../../../src/change-requests/core/pipeline/redo/phase-effects.js';
import {
  type PrepareRedoDeps,
  prepareRedo,
  redoRef,
} from '../../../src/change-requests/core/pipeline/redo/prepare-redo.js';
import { FakeRequestFiles } from '../../../src/change-requests/core/ports/__fakes__/FakeRequestFiles.js';
import type {
  RedoRequest,
  RedoStamp,
} from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  registerRequestFiles,
  resetRequestFiles,
} from '../../../src/change-requests/core/ports/RequestFiles.port.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import {
  FakeGitService,
  getFakeWorktreeFile,
} from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import { seedFakeRun } from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import {
  createInMemoryStore,
  fakeSha,
  type InMemoryStore,
  worktreeKey,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  LeaseRefusedError,
  type PushOptions,
  pushLeaseRef,
  pushPendingRef,
  type WorktreeMerge,
} from '../../../src/shared/core/ports/GitService.port.js';
import { folderExportOver } from '../../_helpers/folder-export.js';
import { KEYS, record, recordedDefinition } from '../../_helpers/redo.js';
import { TestRedoRequests } from '../../_helpers/store-records.js';
import { storeRuns } from '../../_helpers/store-runs.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const BRANCH = 'rogo/cr-7-redo';
const ORIGIN_URL = 'file:///fake/origin.git';

// The shared fake with what a redo decides on: each commit's parents (so `mergeBase` answers
// ancestry), origin's tip of each branch a push moved, a forced push refused unless origin is at
// its lease, and a merge of a base already taken in being "already up to date".
class RedoGit extends FakeGitService {
  readonly parents = new Map<string, string[]>();
  readonly onOrigin = new Map<string, string>();

  constructor(private readonly st: InMemoryStore) {
    super(st);
  }

  head(): string | null {
    return this.st.worktrees.get(worktreeKey(REPO_ID, CR_ID))?.headSha ?? null;
  }

  ancestors(sha: string): Set<string> {
    const seen = new Set<string>();
    const queue = [sha];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(this.parents.get(next) ?? []));
    }
    return seen;
  }

  // Merge commits reachable from `sha`.
  merges(sha: string): number {
    return [...this.ancestors(sha)].filter((s) => (this.parents.get(s)?.length ?? 0) > 1).length;
  }

  // Someone else pushes a commit onto origin's branch.
  theyPush(branch: string): string {
    const sha = fakeSha();
    const tip = this.onOrigin.get(branch);
    this.parents.set(sha, tip === undefined ? [] : [tip]);
    this.onOrigin.set(branch, sha);
    return sha;
  }

  override landOnOrigin(
    repoId: string,
    branch: string,
    subject: string,
    files: Readonly<Record<string, string>> = {},
  ): string {
    const tip = this.origin.get(`${repoId}:${branch}`)?.history.at(-1)?.sha;
    const sha = super.landOnOrigin(repoId, branch, subject, files);
    this.parents.set(sha, tip === undefined ? [] : [tip]);
    return sha;
  }

  override async commitAll(
    ...args: Parameters<FakeGitService['commitAll']>
  ): ReturnType<FakeGitService['commitAll']> {
    const parent = this.head();
    const result = await super.commitAll(...args);
    if (result.sha !== null) this.parents.set(result.sha, parent === null ? [] : [parent]);
    return result;
  }

  override async mergeIntoWorktree(
    repoId: string,
    crId: string,
    ref: string,
    message: string,
  ): Promise<WorktreeMerge> {
    const parent = this.head();
    const tip = await this.headSha(repoId, ref);
    if (
      parent !== null &&
      tip !== null &&
      this.ancestors(parent).has(tip) &&
      this.conflicted.length === 0
    ) {
      return { merged: true, sha: parent };
    }
    const merged = await super.mergeIntoWorktree(repoId, crId, ref, message);
    if (merged.merged && parent !== null && tip !== null)
      this.parents.set(merged.sha, [parent, tip]);
    return merged;
  }

  override mergeBase(_repoId: string, a: string, b: string): Promise<string | null> {
    if (this.ancestors(b).has(a)) return Promise.resolve(a);
    if (this.ancestors(a).has(b)) return Promise.resolve(b);
    return Promise.resolve(null);
  }

  override headSha(repoId: string, branch: string): Promise<string | null> {
    const tip = branch.startsWith('origin/')
      ? this.onOrigin.get(branch.slice('origin/'.length))
      : undefined;
    return tip === undefined ? super.headSha(repoId, branch) : Promise.resolve(tip);
  }

  override async pushBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    options: PushOptions = {},
  ): Promise<void> {
    const sha = options.sha ?? this.head();
    if (sha === null) throw new Error('RedoGit.pushBranch: nothing to push');
    const lease = options.forceWithLease ?? this.refs.get(pushLeaseRef(branch));
    const tip = this.onOrigin.get(branch);
    if (lease !== undefined && tip !== undefined && tip !== lease) {
      throw new LeaseRefusedError(branch, lease);
    }
    if (lease === undefined && tip !== undefined && !this.ancestors(sha).has(tip)) {
      throw new Error(`RedoGit.pushBranch: ${branch} is not a fast-forward`);
    }
    await super.pushBranch(repoId, repoUrl, branch, options);
    this.onOrigin.set(branch, sha);
  }
}

// A TestRedoRequests whose `stamp` crashes once, the first time it is asked to write `field`:
// a worker that died between a part's work and its stamp.
class CrashingRequests extends TestRedoRequests {
  private crashed = false;
  constructor(private readonly field: keyof RedoStamp | null) {
    super();
  }
  override stamp(id: string, stamp: RedoStamp): Promise<RedoRequest> {
    if (this.field !== null && !this.crashed && stamp[this.field] !== undefined) {
      this.crashed = true;
      return Promise.reject(new Error(`worker died before ${this.field} was stamped`));
    }
    return super.stamp(id, stamp);
  }
}

describe('prepareRedo', () => {
  let store: InMemoryStore;
  let git: RedoGit;
  let wt: string;
  let records: ActivityRecordRow[];
  let superseded: number;
  let baseShas: string[];
  let clock: number;
  // The CR's current run (activity-data-model 5.1); null: no run history, every record counts.
  let currentRunId: string | null;
  // Rogo's store of the CR folder's documents, and the exporter a reset writes the folder from
  // (_plans/cr-lands-as-one-commit.md D4: git holds none of it).
  let docs: FakeProducedDocumentRepository;
  let files: FakeRequestFiles;
  let folder: NonNullable<PrepareRedoDeps['folder']>;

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
      git,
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
        findById: (id) => Promise.resolve({ id, repoUrl: ORIGIN_URL } as never),
      },
      records: { listForChangeRequest: () => Promise.resolve(records) },
      runs: {
        currentRun: () =>
          Promise.resolve(currentRunId === null ? null : ({ id: currentRunId } as never)),
        runs: () => Promise.resolve([]),
      },
      crChanges: { bump: () => Promise.resolve(1) },
      folder,
    };
  }

  // Now, in order: records made before a prepare are older than its `appliedAt`, and records
  // made after it are newer. `Date` is faked: a fake commit takes no time, so a real clock would
  // date a record and a prepare's stamps in the same ms.
  function now(): Date {
    clock += 1;
    vi.setSystemTime(clock);
    return new Date(clock);
  }

  function head(): string {
    const sha = git.head();
    if (sha === null) throw new Error('no worktree head');
    return sha;
  }

  function originBranch(): string | undefined {
    return git.onOrigin.get(BRANCH);
  }

  function file(rel: string): string | undefined {
    return getFakeWorktreeFile(store, REPO_ID, CR_ID, rel);
  }

  // One step as the executor runs it: the record with the head it starts from, then its
  // commits, then the push. Returns the head it started from.
  async function step(
    stepKey: string,
    files: Record<string, string>[],
    over: Partial<ActivityRecordRow> = {},
    push = true,
  ): Promise<string> {
    const startedFrom = head();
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
      for (const [rel, content] of Object.entries(commit)) await git.writeFile(wt, rel, content);
      await git.commitAll(wt, `rogo: ${stepKey}`);
    }
    if (push) await git.pushBranch(REPO_ID, ORIGIN_URL, BRANCH);
    return startedFrom;
  }

  // The change request's folder, where the start writes its brief and intake documents.
  const FOLDER = crDocsDirRel(7, 'redo');
  const BRIEF = '# Redo\n\nThe brief.\n';

  // The start, as `startChangeRequest` makes it (_plans/cr-lands-as-one-commit.md D5): the brief
  // and the intake documents in the store and written into the worktree, never committed, and the
  // intake's record naming the branch head it delivered on.
  async function start(): Promise<string> {
    const at = now();
    for (const [rel, content] of [
      [`${FOLDER}/requirements.md`, BRIEF],
      [`${FOLDER}/assessment/intake.md`, 'what intake found\n'],
    ] as const) {
      await docs.save(CR_ID, null, rel, content);
      await git.writeFile(wt, rel, content);
    }
    const sha = head();
    records.push(
      record('r-intake', 'request-intake/cycle-1', 0, {
        activityType: 'request_intake',
        deliveredSha: sha,
        createdAt: at,
        startedAt: at,
      }),
    );
    now();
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
    now();
    const result = await prepareRedo(
      { changeRequestId: CR_ID, stepIndex, phaseId },
      deps(requests),
    );
    now();
    return result;
  }

  // Someone lands a commit on origin's main after the CR branched.
  function advanceMain(rel: string, content: string): string {
    return git.landOnOrigin(REPO_ID, 'main', `main: ${rel}`, { [rel]: content });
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

  async function phases(): Promise<Record<string, string>> {
    const p1 = await step(KEYS.phase(1, 0, 'phase_planner'), [{ 'cr/phase-plan.md': '1' }], {
      phaseId: 'phase-1',
    });
    const p1dev = await step(KEYS.phase(1, 1, 'developer'), [{ 'src/server.ts': 's' }], {
      phaseId: 'phase-1',
    });
    await step(KEYS.phase(1, 2, 'code_review_l1'), [{ 'cr/steps/p1r/result.json': 'ok' }], {
      phaseId: 'phase-1',
    });
    const p2 = await step(KEYS.phase(2, 0, 'phase_planner'), [{ 'cr/phase-plan.md': '2' }], {
      phaseId: 'phase-2',
    });
    await step(KEYS.phase(2, 1, 'developer'), [{ 'src/web.ts': 'w' }], { phaseId: 'phase-2' });
    return { p1, p1dev, p2 };
  }

  beforeEach(async () => {
    registerFrozenSettings(new FakeFrozenSettings());
    files = new FakeRequestFiles();
    registerRequestFiles(files);
    store = createInMemoryStore();
    git = new RedoGit(store);
    docs = new FakeProducedDocumentRepository(store);
    folder = folderExportOver({
      memory: store,
      documents: docs,
      workspace: new FakeWorkspace(git),
      git,
    })();
    records = [];
    currentRunId = null;
    superseded = 0;
    baseShas = [];
    clock = Date.parse('2026-11-08T09:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    // The branch cut from main's head and pushed, as the start leaves it.
    wt = (await git.createWorktree(REPO_ID, CR_ID, BRANCH, 'main')).path;
    const mainTip = await git.headSha(REPO_ID, 'origin/main');
    if (mainTip === null) throw new Error('origin has no main');
    await git.resetWorktree(REPO_ID, CR_ID, mainTip);
    await git.pushBranch(REPO_ID, ORIGIN_URL, BRANCH);
  });

  afterEach(() => {
    vi.useRealTimers();
    resetFrozenSettings();
    resetRequestFiles();
  });

  it('a design run in a user_session with several commits: back to where the design started', async () => {
    const heads = await throughPlanReview();
    const before = head();
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });

    expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

    expect(head()).toBe(heads['design']);
    expect(originBranch()).toBe(heads['design']);
    expect(git.forcedPushes).toEqual([{ repoId: REPO_ID, branch: BRANCH, lease: before }]);
    expect(file('src/design-sketch.ts')).toBeUndefined();
    expect(await git.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
    expect(await requests.findById(asked.id)).toMatchObject({
      headBefore: before,
      resetTo: heads['design'],
      outcome: 'applied',
      appliedAt: expect.any(Date),
      phasesSupersededAt: expect.any(Date),
    });
    expect(superseded).toBe(1);
  });

  // Git holds none of the CR folder (_plans/cr-lands-as-one-commit.md D4): after the reset it is
  // written again from the store as it stood when the redone run began.
  it('writes the CR folder again from the store as of the redone run’s start, nothing committed', async () => {
    await step(KEYS.triage, [{ 'cr/triage.json': '{}' }]);
    await docs.save(CR_ID, 'r-1', `${FOLDER}/design/triage.md`, 'triaged');
    await step(KEYS.design, [{ 'src/design-sketch.ts': 'x' }]);
    await docs.save(CR_ID, 'r-2', `${FOLDER}/design/design.md`, 'v1');
    await git.writeFile(wt, `${FOLDER}/design/design.md`, 'v1');
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 2 });

    expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

    expect(files.placed).toEqual([CR_ID]);
    expect(file(`${FOLDER}/design/triage.md`)).toBe('triaged');
    expect(file(`${FOLDER}/design/design.md`)).toBeUndefined();
    expect(await git.readCommittedFile(wt, `${FOLDER}/design/triage.md`)).toBeNull();
  });

  // activity-data-model 5.1: run 1's records are kept (Phase 6) beside run 2's; the step's latest
  // run is the current run's, so the redo returns to where run 2's design started — never to run
  // 1's, which the unscoped read (one prefix, no applied redo between) would take as its first.
  it('two runs: back to where the current run’s design started, never an earlier run’s', async () => {
    const earlier = await throughPlanReview();
    for (const r of records) r.runId = 'run-1';
    const current = await throughPlanReview();
    for (const r of records) r.runId ??= 'run-2';
    currentRunId = 'run-2';
    expect(current['design']).not.toBe(earlier['design']);
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 2 });

    expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

    expect(head()).toBe(current['design']);
  });

  // The same fixture with no run history (a CR with no current run): today's answer, every record.
  it('two runs with no current run: every record counts, as before run history', async () => {
    const earlier = await throughPlanReview();
    for (const r of records) r.runId = 'run-1';
    await throughPlanReview();
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 2 });

    expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

    expect(head()).toBe(earlier['design']);
  });

  // run-logging 8.1: the reset and the forced push are each an info line with both shas.
  it('logs its reset and its forced push, each with the sha before and after', async () => {
    const heads = await throughPlanReview();
    const before = head();
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 2 });
    const info = vi.spyOn(getLogger(), 'info');
    try {
      expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });
      const said = (msg: string) => info.mock.calls.find((call) => call[1] === msg)?.[0];
      expect(said('redo.reset')).toMatchObject({
        redoNumber: 1,
        branch: BRANCH,
        before,
        after: heads['design'],
      });
      expect(said('redo.force_pushed')).toMatchObject({
        redoNumber: 1,
        branch: BRANCH,
        before,
        after: heads['design'],
      });
      expect(said('redo.prepared')).toMatchObject({ outcome: 'applied', headBefore: before });
    } finally {
      info.mockRestore();
    }
  });

  it('clears design, every review round and downstream work, keeping earlier steps and other runs', async () => {
    await throughPlanReview();
    await step(KEYS.designReview(4), []);
    currentRunId = 'current';
    for (const row of records) row.runId = currentRunId;
    records.push(record('earlier', KEYS.design, 0, { runId: 'earlier-run' }));
    for (const row of records) store.activityRecords.set(row.id, row);
    for (const [number, id] of ['earlier-run', currentRunId].entries())
      seedFakeRun(
        store,
        {
          id,
          changeRequestId: CR_ID,
          number: number + 1,
          reason: 'start',
          redoRequestId: null,
          startedAt: new Date('2026-09-28T09:00:00Z'),
          startedBy: null,
          endedAt: null,
          endReason: null,
          source: 'workflow',
        },
        { current: id === currentRunId },
      );
    const doc = `${FOLDER}/steps/design/cycle-1/result.md`;
    const design = records.find((row) => row.activityType === 'solution_architect');
    if (!design) throw new Error('missing design');
    await docs.save(CR_ID, design.id, doc, 'old design');
    await git.writeFile(wt, doc, 'uncommitted original');
    const requests = new TestRedoRequests(store);
    await ask(requests, { stepIndex: 2 });
    const input = {
      changeRequestId: CR_ID,
      stepIndex: 2,
      phaseId: null,
      clearStepPrefixes: [2, 3, 4, 5, 6, 7].map((n) => `default-cr-${String(n)}`),
    };
    expect(await prepareRedo(input, deps(requests))).toMatchObject({ outcome: 'applied' });
    expect(file(doc)).toBeUndefined();
    expect(await docs.history(CR_ID, doc)).toEqual([]);
    expect([...store.activityRecords.values()].map((row) => row.id)).toEqual(['r-1', 'earlier']);
    const fresh = record('fresh', KEYS.design, 1, { runId: currentRunId });
    store.activityRecords.set(fresh.id, fresh);
    await prepareRedo(input, deps(requests));
    expect(store.activityRecords.has(fresh.id)).toBe(true);
  });

  it('a gate: back to where its first round started, the design kept', async () => {
    const heads = await throughPlanReview();
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 3 });
    await prepare(requests, 3);
    expect(head()).toBe(heads['review']);
    expect(file('cr/design/design.md')).toBe('v1');
  });

  it('the implementation: back to where phase 1 started, the phases superseded', async () => {
    await throughPlanReview();
    const heads = await phases();
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 8 });
    await prepare(requests, 8);
    expect(head()).toBe(heads['p1']);
    expect(file('src/server.ts')).toBeUndefined();
    expect(file('cr/plan.yaml')).toBe('phases: 2');
    expect(superseded).toBe(1);
  });

  it('a phase step: back to where that step started in that phase, no phase superseded', async () => {
    await throughPlanReview();
    const heads = await phases();
    const requests = new TestRedoRequests();
    await ask(requests, { stepIndex: 1, phaseId: 'phase-1' });
    await prepare(requests, 1, 'phase-1');
    expect(head()).toBe(heads['p1dev']);
    expect(superseded).toBe(0);
  });

  it('records from before head_at_start: nothing is reset, the redo still applies', async () => {
    await throughPlanReview();
    for (const r of records) r.headAtStart = null;
    const before = head();
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });
    expect((await prepare(requests, 2)).outcome).toBe('applied');
    expect(head()).toBe(before);
    expect((await requests.findById(asked.id))?.resetTo).toBeNull();
  });

  it('updates from main with a merge commit, and a second redo returns to the merge', async () => {
    const heads = await throughPlanReview();
    const mainTip = advanceMain('MAIN.md', 'landed on main\n');
    const requests = new TestRedoRequests();
    const first = await ask(requests, { stepIndex: 2, updateBase: true });

    await prepare(requests, 2);

    const merge = head();
    expect(git.parents.get(merge)).toEqual([heads['design'], mainTip]);
    expect(originBranch()).toBe(merge);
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
    expect(head()).toBe(merge);
  });

  it('an update from main that conflicts: recorded with its files, the branch left at the reset point', async () => {
    await step(KEYS.triage, [{ 'README.md': 'the change request’s readme\n' }]);
    const designHead = await step(KEYS.design, [{ 'cr/design/design.md': 'v1' }]);
    advanceMain('README.md', 'main’s readme\n');
    git.conflicted = [{ path: 'README.md' } as never];
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2, updateBase: true });

    expect((await prepare(requests, 2)).outcome).toBe('update_conflicted');

    expect(head()).toBe(designHead);
    expect(originBranch()).toBe(designHead);
    expect(await requests.findById(asked.id)).toMatchObject({
      outcome: 'update_conflicted',
      conflict: ['README.md'],
      appliedAt: null,
      baseAfter: null,
    });
    expect(blockingRedo(await requests.list(CR_ID))?.id).toBe(asked.id);
    // Asked again (a retry), it does nothing more.
    expect((await prepare(requests, 2)).outcome).toBe('update_conflicted');
    expect(head()).toBe(designHead);
  });

  it('refuses the forced push when the branch moved on origin, and records why', async () => {
    const heads = await throughPlanReview();
    const theirs = git.theyPush(BRANCH);
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });
    const before = head();

    expect((await prepare(requests, 2)).outcome).toBe('failed');

    expect(originBranch()).toBe(theirs);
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
    expect(head()).toBe(before);
    expect(heads['design']).not.toBe(before);
  });

  it('a lease refused at the push itself (origin moved after it was read): recorded, nothing reset', async () => {
    await throughPlanReview();
    const before = head();
    git.pushFailures.push(new LeaseRefusedError(BRANCH, before));
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });

    expect((await prepare(requests, 2)).outcome).toBe('failed');

    expect(head()).toBe(before);
    expect((await requests.findById(asked.id))?.reason).toContain('the push was refused');
  });

  // push-failure-and-redo-recovery 2.2 (CR-15, prod 2026-11-04): a step's push dropped, so origin
  // is behind the worktree at one of the run's own commits. The redo forces over what origin has.
  it('origin behind the worktree at one of the run’s own commits: forced over it, resetTo stamped', async () => {
    const heads = await throughPlanReview();
    const onOrigin = originBranch();
    // A step whose commit was made and whose push dropped.
    await step(KEYS.phase(1, 0, 'phase_planner'), [{ 'cr/phase-plan.md': '1' }], {}, false);
    const before = head();
    expect(onOrigin).not.toBe(before);
    // The step marked its head push-pending (push-failure-and-redo-recovery 3.1).
    await git.keepRef(REPO_ID, pushPendingRef(BRANCH), before);
    const requests = new TestRedoRequests();
    const asked = await ask(requests, { stepIndex: 2 });

    expect((await prepare(requests, 2)).outcome).toBe('applied');

    expect(originBranch()).toBe(heads['design']);
    expect(head()).toBe(heads['design']);
    // The push that landed dropped the mark: nothing waits to be pushed.
    expect(await git.headSha(REPO_ID, pushPendingRef(BRANCH))).toBeNull();
    expect(await requests.findById(asked.id)).toMatchObject({
      headBefore: before,
      resetTo: heads['design'],
      outcome: 'applied',
    });
  });

  // A redo refused before 2.3 had already rewound the worktree: origin is ahead of it, at a head
  // only that failed request kept. A new redo still finds it the change request's own.
  it('origin ahead of a worktree an earlier failed redo rewound: forced over it', async () => {
    const heads = await throughPlanReview();
    const onOrigin = originBranch();
    await step(KEYS.phase(1, 0, 'phase_planner'), [{ 'cr/phase-plan.md': '1' }], {}, false);
    const lost = head();
    const requests = new TestRedoRequests();
    const earlier = await ask(requests, { stepIndex: 2 });
    await requests.keepHeadBefore(earlier.id, lost);
    await requests.stamp(earlier.id, { outcome: 'failed', reason: 'refused' });
    await git.keepRef(REPO_ID, redoRef(7, earlier.number), lost);
    await git.resetWorktree(REPO_ID, CR_ID, heads['design'] ?? '', { clean: true });
    const asked = await ask(requests, { stepIndex: 2 });

    expect((await prepare(requests, 2)).outcome).toBe('applied');

    expect(onOrigin).not.toBe(heads['design']);
    expect(originBranch()).toBe(heads['design']);
    expect(head()).toBe(heads['design']);
    expect((await requests.findById(asked.id))?.resetTo).toBe(heads['design']);
  });

  it('keeps the old head once: a retry after the reset never replaces it with the reset head', async () => {
    const heads = await throughPlanReview();
    const before = head();
    const requests = new CrashingRequests('resetTo');
    const asked = await ask(requests, { stepIndex: 2 });

    await expect(prepare(requests, 2)).rejects.toThrow('worker died');
    expect(head()).toBe(heads['design']);
    // The retry: HEAD and origin are already at the reset point; the push is a no-op.
    expect((await prepare(requests, 2)).outcome).toBe('applied');

    expect(await git.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
    expect(await requests.findById(asked.id)).toMatchObject({
      headBefore: before,
      resetTo: heads['design'],
    });
    expect(originBranch()).toBe(heads['design']);
  });

  it('each part run twice does its work once', async () => {
    await throughPlanReview();
    advanceMain('MAIN.md', 'landed on main\n');
    for (const field of ['baseAfter', 'phasesSupersededAt', 'appliedAt'] as const) {
      superseded = 0;
      baseShas = [];
      const requests = new CrashingRequests(field);
      await ask(requests, { stepIndex: 6, updateBase: true });
      await expect(prepare(requests, 6)).rejects.toThrow('worker died');
      const afterFirst = head();
      expect((await prepare(requests, 6)).outcome).toBe('applied');
      // One merge commit, whichever part the first attempt died after.
      expect(head()).toBe(afterFirst);
      expect(git.merges(head())).toBe(1);
      // Superseded once, unless the first attempt died before its stamp — then once more,
      // which `supersedeAll` takes as nothing (no live phase is left).
      expect(superseded).toBe(field === 'phasesSupersededAt' ? 2 : 1);
      // Ready for the next round: the plan runs again from the merge.
      await step(KEYS.plan, [{ 'cr/plan.yaml': `phases: ${field}` }]);
    }
  });

  it('does nothing for a signal with no request, or once the request is applied', async () => {
    await throughPlanReview();
    const before = head();
    const requests = new TestRedoRequests();
    expect(await prepare(requests, 2)).toEqual({ outcome: 'none', number: null });
    await ask(requests, { stepIndex: 6 });
    expect((await prepare(requests, 2)).outcome).toBe('none');
    expect(head()).toBe(before);
    expect((await prepare(requests, 6)).outcome).toBe('applied');
    expect((await prepare(requests, 6)).outcome).toBe('none');
  });

  it.each([
    'applied',
    'superseded',
  ] as const)('a stamped %s canonical redo retry cannot reset later work', async (disposition) => {
    await throughPlanReview();
    const requests = new TestRedoRequests();
    let request = await ask(requests, { stepIndex: 6 });
    await prepare(requests, 6);
    if (disposition === 'superseded') {
      request = await ask(requests, { stepIndex: 6 });
      await requests.stamp(request.id, { phasesSupersededAt: new Date() });
      await ask(requests, { stepIndex: 6 });
    }
    await step(KEYS.plan, [{ 'cr/plan.yaml': 'Later work must survive\n' }]);
    const before = head();
    const beforeSuperseded = superseded;
    const repeated = deps(requests);
    const phaseService = storeRuns({ memory: requests.memory }).phases;
    repeated.phases.applyRedoEffects = (id, effects) => phaseService.applyRedoEffects(id, effects);
    const reset = vi.spyOn(git, 'resetWorktree');
    const push = vi.spyOn(git, 'pushBranch');
    const rerun = prepareRedo(
      {
        changeRequestId: CR_ID,
        stepIndex: 6,
        phaseId: null,
        phaseEffects: {
          supersededPhaseIds: [],
          resetPhaseIds: [],
          owner: {
            requestId: request.id,
            generation: 0,
            executionEpoch: 0,
            seq: 1,
            targetStepKey: 'cr/default-cr-6',
          },
        },
      },
      repeated,
    );
    await (disposition === 'applied'
      ? expect(rerun).resolves.toEqual({ outcome: 'applied', number: request.number })
      : expect(rerun).rejects.toBeInstanceOf(StaleRedoPhaseEffectsError));
    expect(reset).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(superseded).toBe(beforeSuperseded);
    expect(head()).toBe(before);
    expect(originBranch()).toBe(before);
  });

  describe('from the first step: it starts over on the latest target branch', () => {
    // The definition's first step, design triage (`recordedDefinition`).
    const FIRST = 1;

    it('after main gains a commit, the worktree starts at main’s head with it, the brief carried, the base recorded, nothing pushed', async () => {
      await start();
      await throughPlanReview();
      const before = head();
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      const asked = await ask(requests, { stepIndex: FIRST });

      expect(await prepare(requests, FIRST)).toEqual({ outcome: 'applied', number: 1 });

      // Main's head itself, no commit on it: the brief and the intake documents carried over as
      // the store holds them, written into the worktree and never committed (cr-lands-as-one-commit
      // D4).
      expect(head()).toBe(mainTip);
      expect(file('MAIN.md')).toBe('landed on main\n');
      expect(file(`${FOLDER}/requirements.md`)).toBe(BRIEF);
      expect(file(`${FOLDER}/assessment/intake.md`)).toBe('what intake found\n');
      expect(await git.readCommittedFile(wt, `${FOLDER}/requirements.md`)).toBeNull();
      // Everything the run made is gone from the branch, and kept under the redo's ref.
      expect(file('cr/design/design.md')).toBeUndefined();
      expect(file('src/design-sketch.ts')).toBeUndefined();
      expect(await git.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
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
      expect(originBranch()).toBe(before);
      expect(await git.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBe(before);
    });

    it('logs the reset, the deferred push and the intake carried', async () => {
      await start();
      await throughPlanReview();
      const before = head();
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });
      const info = vi.spyOn(getLogger(), 'info');
      try {
        await prepare(requests, FIRST);
        const said = (msg: string) => info.mock.calls.find((call) => call[1] === msg)?.[0];
        expect(said('redo.reset')).toMatchObject({ before, after: mainTip, startsOver: true });
        expect(said('redo.push_deferred')).toMatchObject({ branch: BRANCH, lease: before });
        expect(said('redo.intake_carried')).toMatchObject({ files: 2 });
        expect(said('redo.force_pushed')).toBeUndefined();
      } finally {
        info.mockRestore();
      }
    });

    it('a later-step redo after it, before the run pushed, is forced over the kept head', async () => {
      await start();
      await throughPlanReview();
      const before = head();
      advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });
      await prepare(requests, FIRST);
      // The triage and the design run again; nothing reaches origin.
      await step(KEYS.triage, [{ 'cr/triage.json': '{}' }], {}, false);
      const design = await step(KEYS.design, [{ 'cr/design/design.md': 'v2' }], {}, false);
      expect(originBranch()).toBe(before);

      await ask(requests, { stepIndex: 2 });
      expect((await prepare(requests, 2)).outcome).toBe('applied');

      expect(head()).toBe(design);
      expect(originBranch()).toBe(design);
      expect(await git.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBeNull();
    });

    it('a later-step redo is unchanged: back to its own point, main’s commit not taken', async () => {
      await start();
      const heads = await throughPlanReview();
      advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      const asked = await ask(requests, { stepIndex: 2 });

      expect(await prepare(requests, 2)).toEqual({ outcome: 'applied', number: 1 });

      expect(head()).toBe(heads['design']);
      expect(originBranch()).toBe(heads['design']);
      expect(file('MAIN.md')).toBeUndefined();
      expect(baseShas).toEqual([]);
      expect(await requests.findById(asked.id)).toMatchObject({
        resetTo: heads['design'],
        baseAfter: null,
      });
      expect(await git.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBeNull();
    });

    it('asked to update from main too: there is nothing to merge, no merge commit is made', async () => {
      await start();
      await throughPlanReview();
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST, updateBase: true });

      expect((await prepare(requests, FIRST)).outcome).toBe('applied');

      expect(git.merges(head())).toBe(0);
      expect(baseShas).toEqual([mainTip]);
    });

    // Each part checks its own stamp: a worker that died before `resetTo` was stamped resets and
    // carries again onto the same head (no carry commit, the lease kept once); one that died
    // after finds it stamped and touches nothing.
    it.each([
      'resetTo',
      'appliedAt',
    ] as const)('a retry after a crash before %s is stamped does the reset once', async (field) => {
      await start();
      await throughPlanReview();
      const before = head();
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new CrashingRequests(field);
      const asked = await ask(requests, { stepIndex: FIRST });
      await expect(prepare(requests, FIRST)).rejects.toThrow('worker died');
      const afterFirst = head();
      const reset = vi.spyOn(git, 'resetWorktree');
      expect((await prepare(requests, FIRST)).outcome).toBe('applied');
      expect(reset).toHaveBeenCalledTimes(field === 'resetTo' ? 1 : 0);
      expect(head()).toBe(mainTip);
      expect(file(`${FOLDER}/requirements.md`)).toBe(BRIEF);
      if (field === 'appliedAt') expect(head()).toBe(afterFirst);
      expect(await git.headSha(REPO_ID, redoRef(7, 1))).toBe(before);
      expect(await git.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBe(before);
      expect(await requests.findById(asked.id)).toMatchObject({
        headBefore: before,
        resetTo: mainTip,
        baseAfter: mainTip,
        outcome: 'applied',
      });
      expect(originBranch()).toBe(before);
      // Applied: asked again, nothing at all.
      expect((await prepare(requests, FIRST)).outcome).toBe('none');
    });

    it('origin’s branch moved: stopped on the record, nothing reset', async () => {
      await start();
      await throughPlanReview();
      const before = head();
      const theirs = git.theyPush(BRANCH);
      const requests = new TestRedoRequests();
      const asked = await ask(requests, { stepIndex: FIRST });

      expect((await prepare(requests, FIRST)).outcome).toBe('failed');

      expect(head()).toBe(before);
      expect(originBranch()).toBe(theirs);
      expect((await requests.findById(asked.id))?.reason).toContain('someone else pushed to it');
      expect(await git.headSha(REPO_ID, pushLeaseRef(BRANCH))).toBeNull();
      expect(baseShas).toEqual([]);
    });

    it('its intake’s record not kept: the brief is carried as the store held it when the first step started', async () => {
      await start();
      records = records.filter((r) => r.activityType !== 'request_intake');
      await throughPlanReview();
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });

      expect((await prepare(requests, FIRST)).outcome).toBe('applied');

      expect(head()).toBe(mainTip);
      expect(file(`${FOLDER}/requirements.md`)).toBe(BRIEF);
    });

    // The folder is carried as of the first step's latest run: a document the run wrote after it
    // began is not, and nothing of it is committed.
    it('carries only what the store held before the first step began, never a later step’s document', async () => {
      await start();
      await throughPlanReview();
      await docs.save(CR_ID, 'r-design', `${FOLDER}/design/design.md`, 'v1');
      const mainTip = advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      await ask(requests, { stepIndex: FIRST });

      expect((await prepare(requests, FIRST)).outcome).toBe('applied');

      expect(head()).toBe(mainTip);
      expect(file(`${FOLDER}/requirements.md`)).toBe(BRIEF);
      expect(file(`${FOLDER}/design/design.md`)).toBeUndefined();
    });

    it('the store holds nothing of the folder from before the first step: stopped on the record', async () => {
      await throughPlanReview();
      advanceMain('MAIN.md', 'landed on main\n');
      const requests = new TestRedoRequests();
      const asked = await ask(requests, { stepIndex: FIRST });

      expect((await prepare(requests, FIRST)).outcome).toBe('failed');

      expect((await requests.findById(asked.id))?.reason).toContain(
        `the store holds nothing under ${FOLDER} from before the first step`,
      );
      expect(baseShas).toEqual([]);
    });
  });
});
