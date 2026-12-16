// The merge check's seam (_plans/merge-conflict-with-main.md 1.5, 1.8), over the harness's
// fakes: a clean base runs and clears a stale merge conflict; a conflict is stored with its
// items, a queued proposal and the refused record, and refuses with the target and files; the
// same one found again is kept, a new target sha supersedes it, a retry keeps it; a check that
// cannot be made stores and clears nothing; a redo's conflicted update raises the same merge
// conflict for every activity.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BASE_CONFLICT_REASON } from '../../../src/change-requests/core/domain/base-conflict.js';
import {
  assertBaseMergeable,
  BaseConflictError,
  BaseUncheckedError,
} from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import { getBaseConflicts } from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getRedoRequests } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import type { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import {
  getGitService,
  type MergeConflictFile,
} from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import type { TestBaseConflicts } from '../../_helpers/store-records.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const REPO = TEST_IDS.repositoryId;

function git(): FakeGitService {
  return getGitService() as FakeGitService;
}

function conflicts(): TestBaseConflicts {
  return getBaseConflicts() as TestBaseConflicts;
}

async function seedCr(): Promise<{ id: string; head: string }> {
  const cr = await createCrWithBranch(
    { repositoryId: REPO, title: 'Rename the picker', requirements: '# r\n' },
    'tester',
  );
  if (cr.worktreePath === null) throw new Error('no worktree');
  await git().writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 3;\n');
  const { sha } = await git().commitAll(cr.worktreePath, 'the CR’s picker');
  if (sha === null) throw new Error('nothing committed');
  return { id: cr.id, head: sha };
}

// develop moves on origin with a change to the same line and a binary file; the merge of it
// conflicts as git would name it.
function developConflicts(head: string, subject = 'fix(web): the picker the other way'): string {
  const tip = git().landOnOrigin(REPO, 'develop', subject);
  const picker: MergeConflictFile = {
    path: 'src/picker.ts',
    kind: 'content',
    oursPath: null,
    theirsPath: null,
    base: 'export const picker = 1;\n',
    ours: 'export const picker = 3;\n',
    theirs: 'export const picker = 2;\n',
    marked:
      `<<<<<<< ${head}\nexport const picker = 3;\n||||||| 1234567\nexport const picker = 1;\n` +
      `=======\nexport const picker = 2;\n>>>>>>> ${tip}\n`,
  };
  const logo: MergeConflictFile = {
    path: 'logo.png',
    kind: 'binary',
    oursPath: null,
    theirsPath: null,
    base: null,
    ours: null,
    theirs: null,
    marked: null,
  };
  git().conflicted = [picker, logo];
  return tip;
}

const CHECK = { activityType: 'cr_reviewer', check: true } as const;

function foundReasons(harness: TestHarness): number {
  return harness.store.publishedEvents.filter(
    (e) => e.type === 'cr.changed' && e.data['reason'] === 'base_conflict.found',
  ).length;
}

describe('assertBaseMergeable (merge-conflict-with-main 1.5)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('nothing on develop the CR lacks: it runs, nothing is stored', async () => {
    const { id } = await seedCr();
    await assertBaseMergeable({ ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' });
    expect(conflicts().rows.size).toBe(0);
    expect(foundReasons(harness)).toBe(0);
  });

  it('develop moved and merges cleanly: it runs', async () => {
    const { id } = await seedCr();
    git().landOnOrigin(REPO, 'develop', 'docs: elsewhere');
    await assertBaseMergeable({ ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' });
    expect(conflicts().rows.size).toBe(0);
  });

  it('a conflict is stored with its items and a queued proposal, and refuses naming the target and files', async () => {
    const { id, head } = await seedCr();
    const tip = developConflicts(head);

    const refused = assertBaseMergeable({
      ...CHECK,
      changeRequestId: id,
      activityRecordId: 'rec-1',
    });

    await expect(refused).rejects.toThrow(BaseConflictError);
    await expect(refused).rejects.toThrow(
      `${BASE_CONFLICT_REASON}develop in src/picker.ts, logo.png`,
    );
    const current = await getBaseConflicts().current(id);
    expect(current).toMatchObject({
      changeRequestId: id,
      source: 'check',
      redoRequestId: null,
      activityType: 'cr_reviewer',
      targetBranch: 'develop',
      targetSha: tip,
      oursSha: head,
      commits: [{ sha: tip, subject: 'fix(web): the picker the other way' }],
      commitsTotal: 1,
      files: ['src/picker.ts', 'logo.png'],
      recordIds: ['rec-1'],
      status: 'open',
      proposalState: 'queued',
    });
    const items = (await getBaseConflicts().get(current?.id ?? ''))?.items ?? [];
    expect(items.map((i) => [i.path, i.kind, i.why, i.left, i.right])).toEqual([
      ['src/picker.ts', 'text', null, 'export const picker = 2;\n', 'export const picker = 3;\n'],
      ['logo.png', 'file', 'binary', null, null],
    ]);
    expect(foundReasons(harness)).toBe(1);
  });

  it('found again at the same shas: kept with its decisions; a retry of the same record adds nothing', async () => {
    const { id, head } = await seedCr();
    developConflicts(head);
    const input = { ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' };
    await expect(assertBaseMergeable(input)).rejects.toThrow(BaseConflictError);
    const first = await getBaseConflicts().current(id);
    const [item] = (await getBaseConflicts().get(first?.id ?? ''))?.items ?? [];
    await getBaseConflicts().decide(item?.id ?? '', { outcome: 'left', text: null }, 'auth0|ada');

    // The same record again (a retry after the write), then a Resume's new record.
    await expect(assertBaseMergeable(input)).rejects.toThrow(BaseConflictError);
    await expect(assertBaseMergeable({ ...input, activityRecordId: 'rec-2' })).rejects.toThrow(
      BaseConflictError,
    );

    const again = await getBaseConflicts().current(id);
    expect(again?.id).toBe(first?.id);
    expect(again?.recordIds).toEqual(['rec-1', 'rec-2']);
    expect(again?.counts.decided).toBe(1);
    expect(conflicts().rows.size).toBe(1);
  });

  it('develop moved again: the new merge conflict supersedes the old', async () => {
    const { id, head } = await seedCr();
    developConflicts(head);
    const input = { ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' };
    await expect(assertBaseMergeable(input)).rejects.toThrow(BaseConflictError);
    const first = await getBaseConflicts().current(id);

    const tip = developConflicts(head, 'fix(web): and again');
    await expect(assertBaseMergeable({ ...input, activityRecordId: 'rec-2' })).rejects.toThrow(
      BaseConflictError,
    );

    const second = await getBaseConflicts().current(id);
    expect(second?.id).not.toBe(first?.id);
    expect(second).toMatchObject({ targetSha: tip, commitsTotal: 2, recordIds: ['rec-2'] });
    expect((await getBaseConflicts().get(first?.id ?? ''))?.status).toBe('superseded');
  });

  it('a clean check supersedes a stale open merge conflict', async () => {
    const { id, head } = await seedCr();
    developConflicts(head);
    const input = { ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' };
    await expect(assertBaseMergeable(input)).rejects.toThrow(BaseConflictError);
    git().conflicted = [];

    await assertBaseMergeable({ ...input, activityRecordId: 'rec-2' });

    expect(await getBaseConflicts().current(id)).toBeNull();
    expect([...conflicts().rows.values()].map((r) => r.status)).toEqual(['superseded']);
  });

  it('a check that cannot be made refuses with why, stores nothing and clears nothing', async () => {
    const { id, head } = await seedCr();
    developConflicts(head);
    const input = { ...CHECK, changeRequestId: id, activityRecordId: 'rec-1' };
    await expect(assertBaseMergeable(input)).rejects.toThrow(BaseConflictError);
    git().conflicted = [];
    git().fetchFails = new Error('Could not resolve host: github.com');

    const refused = assertBaseMergeable({ ...input, activityRecordId: 'rec-2' });

    await expect(refused).rejects.toThrow(BaseUncheckedError);
    await expect(refused).rejects.toThrow(
      'Could not check whether develop merges into this change request: the fetch of origin failed (Could not resolve host: github.com)',
    );
    expect((await getBaseConflicts().current(id))?.recordIds).toEqual(['rec-1']);
    expect(conflicts().rows.size).toBe(1);
  });
});

async function conflictedRedo(id: string): Promise<string> {
  const redo = await getRedoRequests().create({
    changeRequestId: id,
    stepIndex: 2,
    phaseId: null,
    stepKey: 'default-cr-2--',
    label: 'Solution Architect',
    instructions: null,
    updateBase: true,
    replaces: {},
    requestedBy: 'tester',
  });
  await getRedoRequests().stamp(redo.id, {
    outcome: 'update_conflicted',
    conflict: ['src/picker.ts', 'logo.png'],
  });
  return redo.id;
}

describe('a redo’s conflicted update (merge-conflict-with-main 1.8)', () => {
  beforeEach(() => {
    buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('raises the same merge conflict for every activity, source redo, right the worktree head', async () => {
    const { id, head } = await seedCr();
    const tip = developConflicts(head);
    const redo = await conflictedRedo(id);

    for (const [activityType, recordId] of [
      ['solution_architect', 'rec-1'],
      ['design_review_l1', 'rec-2'],
    ] as const) {
      await expect(
        assertBaseMergeable({
          changeRequestId: id,
          activityRecordId: recordId,
          activityType,
          check: false,
        }),
      ).rejects.toThrow(`${BASE_CONFLICT_REASON}develop in src/picker.ts, logo.png`);
    }

    const current = await getBaseConflicts().current(id);
    expect(current).toMatchObject({
      source: 'redo',
      redoRequestId: redo,
      activityType: 'solution_architect',
      targetSha: tip,
      oursSha: head,
      commitsTotal: 1,
      recordIds: ['rec-1', 'rec-2'],
      proposalState: 'queued',
    });
    expect(conflicts().rows.size).toBe(1);
  });

  it('when the merge cannot be read as a conflict, it leaves the refusal to the redo', async () => {
    const { id } = await seedCr();
    await conflictedRedo(id);
    await assertBaseMergeable({
      changeRequestId: id,
      activityRecordId: 'rec-1',
      activityType: 'solution_architect',
      check: false,
    });
    expect(conflicts().rows.size).toBe(0);
  });
});
