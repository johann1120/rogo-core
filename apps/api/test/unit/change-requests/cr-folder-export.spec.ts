// The CR folder as the store's export (one-cr-store 9.1, 9.5), on the fakes: a delivery writes only
// its own attempt's outbox entries at their revisions into the worktree and never commits
// (_plans/cr-lands-as-one-commit.md 1.1), an entry is marked exported once written, a crash between
// the write and the mark writes the same bytes again, and the worktree can go: every reader answers
// from the store, and a new worktree gets the folder back (`materialize`).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrStorePlanFileStore } from '../../../src/change-requests/core/deliverables/plan-file-store.js';
import { deliverStepFiles } from '../../../src/change-requests/core/deliverables/produce.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import {
  registerCrDocumentRetention,
  resetCrDocumentRetention,
} from '../../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import {
  registerCrFolderExport,
  resetCrFolderExport,
} from '../../../src/change-requests/core/ports/CrFolderExport.port.js';
import {
  registerProducedDocumentRepository,
  resetProducedDocumentRepository,
} from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  registerWorkspace,
  resetWorkspace,
} from '../../../src/change-requests/core/ports/Workspace.port.js';
import { CrFolderExport } from '../../../src/change-requests/infrastructure/git/cr-folder-export.js';
import { sha256 } from '../../../src/shared/core/domain/content-digest.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const REPO = 'repo-1';
const CR = 'cr-1';
const FOLDER = '_rogo/change-requests/CR-1-export';
const SHARED = `${FOLDER}/design/shared.md`;
const stepFile = (step: string, file: string) => `${FOLDER}/steps/${step}/cycle-1/${file}`;

interface World {
  memory: InMemoryStore;
  git: FakeGitService;
  documents: FakeProducedDocumentRepository;
  store: FakeCrStore;
  retention: CrDocumentRetention;
  worktree: string;
}

let w: World;

async function world(): Promise<World> {
  const memory = createInMemoryStore();
  const git = new FakeGitService(memory);
  const documents = new FakeProducedDocumentRepository(memory);
  const store = new FakeCrStore(memory);
  const workspace = new FakeWorkspace(git);
  const exporter = new CrFolderExport({
    store: () => store,
    documents: () => documents,
    workspace: () => workspace,
    git: () => git,
  });
  const retention = new CrDocumentRetention({
    git,
    documents,
    changeRequests: { findById: () => Promise.resolve(null) },
    folder: () => exporter,
  });
  registerGitService(git);
  registerWorkspace(workspace);
  registerProducedDocumentRepository(documents);
  registerCrDocumentRetention(retention);
  registerCrFolderExport(exporter);
  const { path } = await git.createWorktree(REPO, CR, 'cr-1-export', 'main');
  return { memory, git, documents, store, retention, worktree: path };
}

function deliver(record: string | null, step: string, content: string, extraPaths?: string[]) {
  return deliverStepFiles({
    changeRequestId: CR,
    ...(record !== null && { activityRecordId: record }),
    worktreePath: w.worktree,
    crNumber: 1,
    crSlug: 'export',
    stepKey: `${step}/cycle-1`,
    files: [{ file: 'result.md', content }],
    ...(extraPaths !== undefined && { extraPaths }),
  });
}

function commits() {
  return w.memory.worktrees.get(`${REPO}/${CR}`)?.commits ?? [];
}

function inWorktree(path: string) {
  return w.git.readFile(REPO, CR, path);
}

beforeEach(async () => {
  w = await world();
});
afterEach(() => {
  resetGitService();
  resetWorkspace();
  resetProducedDocumentRepository();
  resetCrDocumentRetention();
  resetCrFolderExport();
});

describe('a delivery writes only its own attempt’s entries, and commits nothing', () => {
  it('two parallel deliveries each write only their own files, at their own revisions', async () => {
    // Both renderers write the shared document, the parallel one last: its draft is the
    // worktree's file when the first delivers.
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: 'own',
      worktreePath: w.worktree,
      path: SHARED,
      content: 'own accepted bytes',
    });
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: 'parallel',
      worktreePath: w.worktree,
      path: SHARED,
      content: 'parallel draft',
    });
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: 'parallel',
      worktreePath: w.worktree,
      path: stepFile('parallel', 'output.md'),
      content: 'parallel output',
    });

    const first = await deliver('own', 'own', 'VERDICT: completed\n', [SHARED]);
    expect([...first.paths].toSorted((a, b) => a.localeCompare(b))).toEqual([
      SHARED,
      stepFile('own', 'result.md'),
    ]);
    expect(first.revisions).toHaveLength(1);
    expect(await inWorktree(SHARED)).toBe('own accepted bytes');
    expect(await inWorktree(stepFile('own', 'result.md'))).toBe('VERDICT: completed\n');

    const second = await deliver('parallel', 'parallel', 'VERDICT: completed\n', [SHARED]);
    expect([...second.paths].toSorted((a, b) => a.localeCompare(b))).toEqual([
      SHARED,
      stepFile('parallel', 'output.md'),
      stepFile('parallel', 'result.md'),
    ]);
    expect(await inWorktree(SHARED)).toBe('parallel draft');

    // Every entry of both attempts is written and marked; the outbox holds one per revision; no
    // commit was made.
    expect(w.memory.crOutboxExports).toHaveLength(5);
    expect(w.memory.crOutboxExports.every((row) => row.exportedAt !== null)).toBe(true);
    expect(commits()).toEqual([]);
  });

  it('a delivery no attempt owns takes only its own paths; a retry adds no revision', async () => {
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: null,
      worktreePath: w.worktree,
      path: `${FOLDER}/plan.yaml`,
      content: 'plan bytes',
    });
    const first = await deliver(null, 'override', 'VERDICT: approved\n');
    expect(first.paths).toEqual([stepFile('override', 'result.md')]);
    // An identical delivery is a retry: the same revision back, nothing new stored.
    const again = await deliver(null, 'override', 'VERDICT: approved\n');
    expect(again.revisions).toEqual(first.revisions);
    expect(await w.documents.history(CR, stepFile('override', 'result.md'))).toHaveLength(1);
    expect(commits()).toEqual([]);
  });

  it('an attempt returning to bytes it delivered before writes what it delivers now', async () => {
    await deliver('own', 'own', 'A\n');
    await deliver('own', 'own', 'B\n');
    await deliver('own', 'own', 'A\n');
    expect(await inWorktree(stepFile('own', 'result.md'))).toBe('A\n');
    expect(await w.documents.history(CR, stepFile('own', 'result.md'))).toHaveLength(3);
  });
});

describe('an entry is marked exported once written', () => {
  it('a crash between the write and the mark writes the same bytes again, once', async () => {
    const acknowledge = vi
      .spyOn(w.store.outbox, 'acknowledge')
      .mockRejectedValueOnce(new Error('worker lost before the mark'));
    await expect(deliver('own', 'own', 'VERDICT: completed\n')).rejects.toThrow('worker lost');
    expect(w.memory.crOutboxExports.map((row) => row.exportedAt)).toEqual([null]);

    acknowledge.mockRestore();
    // The retry: the same bytes written again — no new revision — and the entry marked now.
    await deliver('own', 'own', 'VERDICT: completed\n');
    expect(await inWorktree(stepFile('own', 'result.md'))).toBe('VERDICT: completed\n');
    expect(w.memory.crOutboxExports).toHaveLength(1);
    expect(w.memory.crOutboxExports[0]?.exportedAt).not.toBeNull();
  });

  it('a write-through no attempt owns is marked once written; one a crash left is written again', async () => {
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: null,
      worktreePath: w.worktree,
      path: `${FOLDER}/requirements.md`,
      content: 'requirements',
    });
    expect(w.memory.crOutboxExports[0]?.exportedAt).not.toBeNull();

    // A store write whose export never ran (the worker died between them).
    await w.retention.retain({
      changeRequestId: CR,
      activityRecordId: null,
      path: `${FOLDER}/plan.yaml`,
      content: 'plan v2',
    });
    expect(await inWorktree(`${FOLDER}/plan.yaml`)).toBeNull();
    await deliver('own', 'own', 'VERDICT: completed\n');
    expect(await inWorktree(`${FOLDER}/plan.yaml`)).toBe('plan v2');
    expect(w.memory.crOutboxExports.every((row) => row.exportedAt !== null)).toBe(true);
  });
});

function exporter(): CrFolderExport {
  return new CrFolderExport({
    store: () => w.store,
    documents: () => w.documents,
    workspace: () => new FakeWorkspace(w.git),
    git: () => w.git,
  });
}

describe('materialize writes the whole folder from the store', () => {
  it('each path at its newest revision; before `asOf`, as the store held it then', async () => {
    const retain = (path: string, content: string) =>
      w.retention.retain({ changeRequestId: CR, activityRecordId: null, path, content });
    await retain(`${FOLDER}/requirements.md`, 'brief v1');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const cut = new Date();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await retain(`${FOLDER}/requirements.md`, 'brief v2');
    await retain(stepFile('later', 'result.md'), 'VERDICT: completed\n');

    const now = await exporter().materialize({
      changeRequestId: CR,
      worktreePath: w.worktree,
      crDocsDir: FOLDER,
    });
    expect(now).toEqual([`${FOLDER}/requirements.md`, stepFile('later', 'result.md')]);
    expect(await inWorktree(`${FOLDER}/requirements.md`)).toBe('brief v2');

    const then = await exporter().materialize({
      changeRequestId: CR,
      worktreePath: w.worktree,
      crDocsDir: FOLDER,
      asOf: cut,
    });
    expect(then).toEqual([`${FOLDER}/requirements.md`]);
    expect(await inWorktree(`${FOLDER}/requirements.md`)).toBe('brief v1');
    expect(commits()).toEqual([]);
  });

  it('an empty newest revision is a removal: the path is not written', async () => {
    const retain = (path: string, content: string) =>
      w.retention.retain({ changeRequestId: CR, activityRecordId: null, path, content });
    await retain(stepFile('asked', 'result.md'), 'VERDICT: approved\n');
    await retain(stepFile('asked', 'superseded/1/result.md'), 'VERDICT: approved\n');
    await retain(stepFile('asked', 'result.md'), '');
    const written = await exporter().materialize({
      changeRequestId: CR,
      worktreePath: w.worktree,
      crDocsDir: FOLDER,
    });
    expect(written).toEqual([stepFile('asked', 'superseded/1/result.md')]);
  });
});

describe('removing the worktree leaves every reader answering', () => {
  it('reads the plan, the requirements and a step’s result from the store, and re-exports them', async () => {
    const plans = new CrStorePlanFileStore(
      () => w.documents,
      () => w.retention,
    );
    await plans.write(
      w.worktree,
      `${w.worktree}/${FOLDER}`,
      {
        version: 1,
        cr: 'CR-1',
        summary: 'Plan',
        status: 'planned',
        phases: [
          {
            id: 'P1',
            title: 'One',
            status: 'pending',
            satisfies: ['R1'],
            files: ['src/a.ts'],
            beyondCode: [],
            steps: [
              {
                id: 'S1',
                title: 'Do it',
                does: ['It'],
                files: ['src/a.ts'],
                doneMeans: ['Done'],
                after: [],
                status: 'pending',
              },
            ],
          },
        ],
      },
      CR,
    );
    await w.retention.write({
      changeRequestId: CR,
      activityRecordId: null,
      worktreePath: w.worktree,
      path: `${FOLDER}/requirements.md`,
      content: 'requirements',
    });
    await deliver('own', 'own', 'VERDICT: completed\n');
    expect(commits()).toEqual([]);

    await w.git.removeWorktree(REPO, CR, null);
    expect(w.memory.worktrees.get(`${REPO}/${CR}`)).toBeUndefined();

    expect((await plans.read('/gone', FOLDER, CR))?.summary).toBe('Plan');
    expect((await w.documents.latest(CR, `${FOLDER}/requirements.md`))?.content).toBe(
      'requirements',
    );
    expect(
      (await w.documents.byRecord(CR, 'own', `${FOLDER}/steps/`)).map((one) => one.content),
    ).toEqual(['VERDICT: completed\n']);

    // A new worktree gets the attempt's files back from the outbox, byte for byte.
    const { path } = await w.git.createWorktree(REPO, CR, 'cr-1-export', 'main');
    const exported = await new CrFolderExport({
      store: () => w.store,
      documents: () => w.documents,
      workspace: () => new FakeWorkspace(w.git),
      git: () => w.git,
    }).delivery({
      changeRequestId: CR,
      activityRecordId: 'own',
      worktreePath: path,
      stepDir: `${FOLDER}/steps/own/cycle-1`,
      paths: [],
    });
    expect(exported.paths).toEqual([stepFile('own', 'result.md')]);
    expect(exported.entries).toEqual([]);
    const back = await w.git.readFile(REPO, CR, stepFile('own', 'result.md'));
    expect(sha256(back ?? '')).toBe(sha256('VERDICT: completed\n'));
  });
});
