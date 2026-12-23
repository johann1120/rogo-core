// The executor's merge check with the CR's target branch (_plans/merge-conflict-with-main.md):
// an activity that declares it needs a mergeable base — the final review — runs on a clean base
// exactly as before (0.3); on a target that conflicts it is refused with the target and files
// named, its record failed with the reason and the merge conflict stored with its items, linked
// to that record, its proposal queued; an activity that does not declare it runs (1.6). The real
// ActivityExecutor over a stub Prisma and the in-memory port fakes, as redo-executor.spec.ts runs
// it; the fake executor the integration suite uses, beside.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checksMergeableBase } from '../../../src/agent-execution/core/assignments/panel-run.js';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { getActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getBaseConflicts } from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  getGitService,
  type IGitService,
  registerGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

interface RecordWrite {
  status?: string;
  errorMessage?: string | null;
}

function row(id: string): { id: string; attemptNumber: number } {
  return { id, attemptNumber: 1 };
}

function stubPrisma(): { prisma: PrismaClient; creates: string[]; updates: RecordWrite[] } {
  const creates: string[] = [];
  const updates: RecordWrite[] = [];
  const prisma = {
    activityRecord: {
      create: (args: { data: { id: string } }) => {
        creates.push(args.data.id);
        return Promise.resolve(row(args.data.id));
      },
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      update: (args: { where: { id: string }; data: RecordWrite }) => {
        updates.push(args.data);
        return Promise.resolve(row(args.where.id));
      },
      findUnique: () => Promise.resolve({ outputData: null }),
    },
  } as unknown as PrismaClient;
  return { prisma, creates, updates };
}

// A CR with one commit on its branch.
async function seedCr(): Promise<{ id: string; head: string }> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Rename the picker', requirements: '# r\n' },
    'tester',
  );
  if (cr.worktreePath === null) throw new Error('no worktree');
  const git = getGitService();
  await git.writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 1;\n');
  const { sha } = await git.commitAll(cr.worktreePath, 'the first commit');
  if (sha === null) throw new Error('nothing committed');
  return { id: cr.id, head: sha };
}

// The target branch on origin, scripted: its tip, and nothing on it the CR lacks.
function cleanBase(log: string[]): void {
  const git = getGitService();
  const scripted: Partial<IGitService> = {
    headSha: (repoId, branch) =>
      branch === 'origin/develop' ? Promise.resolve('t-develop') : git.headSha(repoId, branch),
    logRange: (repoId, from, to, limit) => {
      if (to !== 't-develop') return git.logRange(repoId, from, to, limit);
      log.push(`logRange ${from}..${to}`);
      return Promise.resolve({ count: 0, commits: [] });
    },
    mergeCheck: (_repoId, ours, theirs) => {
      log.push(`mergeCheck ${ours} ${theirs}`);
      return Promise.resolve({ clean: true });
    },
  };
  registerGitService(
    new Proxy(git, {
      get(target, prop, receiver) {
        return (
          scripted[prop as keyof IGitService] ?? (Reflect.get(target, prop, receiver) as unknown)
        );
      },
    }),
  );
}

// develop moves on origin and its merge conflicts in the picker, as git would name it.
function conflictingBase(head: string): string {
  const git = getGitService() as FakeGitService;
  const tip = git.landOnOrigin(TEST_IDS.repositoryId, 'develop', 'fix(web): the picker');
  git.conflicted = [
    {
      path: 'src/picker.ts',
      kind: 'content',
      oursPath: null,
      theirsPath: null,
      base: 'export const picker = 0;\n',
      ours: 'export const picker = 1;\n',
      theirs: 'export const picker = 2;\n',
      marked:
        `<<<<<<< ${head}\nexport const picker = 1;\n||||||| 1234567\nexport const picker = 0;\n` +
        `=======\nexport const picker = 2;\n>>>>>>> ${tip}\n`,
    },
  ];
  return tip;
}

const REFUSAL = 'Merge conflict with develop in src/picker.ts';

// Every event the run published, `cr.changed` by its reason.
function published(events: readonly WorkflowEvent[]): string[] {
  return events.map((e) =>
    e.type === 'cr.changed' ? `cr.changed:${String(e.data['reason'])}` : e.type,
  );
}

describe('the merge check in the executor (merge-conflict-with-main)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('0.3 a final review on a clean base runs exactly as before: one record, its events, no park', async () => {
    const { id } = await seedCr();
    cleanBase([]);
    const { prisma, creates, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    harness.store.publishedEvents.length = 0;

    const out = await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'cr_reviewer',
      changeRequestId: id,
    });

    expect(out.result.status).toBe('success');
    expect(creates).toHaveLength(1);
    expect(updates.filter((u) => u.status === 'failed')).toEqual([]);
    expect(published(harness.store.publishedEvents)).toEqual([
      'cr.activity.started',
      'cr.changed:activity.started',
      'cr.activity.completed',
      'cr.changed:activity.completed',
    ]);
  });

  it('0.3 the fake executor the integration suite runs does the same', async () => {
    const { id } = await seedCr();
    cleanBase([]);
    harness.store.publishedEvents.length = 0;

    const out = await getActivityExecutor().execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'cr_reviewer',
      changeRequestId: id,
    });

    expect(out.result.status).toBe('success');
    expect(harness.store.activityRecords.get(out.activityRecordId)?.status).toBe('success');
    expect(published(harness.store.publishedEvents)).toEqual([
      'cr.changed:activity.started',
      'cr.changed:activity.completed',
    ]);
  });

  it('1.6 a final review on a conflicting target is refused: record failed, merge conflict stored', async () => {
    const { id, head } = await seedCr();
    const tip = conflictingBase(head);
    const { prisma, creates, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    harness.store.publishedEvents.length = 0;

    await expect(
      executor.execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'cr_reviewer',
        changeRequestId: id,
      }),
    ).rejects.toThrow(REFUSAL);

    // A step that cannot run is a step that ran and failed: its record says why.
    expect(creates).toHaveLength(1);
    expect(updates.map((u) => [u.status, u.errorMessage])).toEqual([['failed', REFUSAL]]);
    expect(published(harness.store.publishedEvents)).toEqual([
      'cr.activity.started',
      'cr.changed:activity.started',
      'cr.changed:base_conflict.found',
      'cr.activity.completed',
      'cr.changed:activity.failed',
    ]);
    const stored = await getBaseConflicts().current(id);
    expect(stored).toMatchObject({
      source: 'check',
      activityType: 'cr_reviewer',
      targetSha: tip,
      oursSha: head,
      files: ['src/picker.ts'],
      recordIds: creates,
      proposalState: 'queued',
    });
    expect(stored?.counts.conflicts).toBe(1);
  });

  it('1.6 the fake executor refuses the same way', async () => {
    const { id, head } = await seedCr();
    conflictingBase(head);

    await expect(
      getActivityExecutor().execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'cr_reviewer',
        changeRequestId: id,
      }),
    ).rejects.toThrow(REFUSAL);

    const failed = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === id && r.status === 'failed',
    );
    expect(failed.map((r) => r.errorMessage)).toEqual([REFUSAL]);
    expect((await getBaseConflicts().current(id))?.recordIds).toEqual(failed.map((r) => r.id));
  });

  it('1.6 an activity that does not declare it runs on the same conflicting target', async () => {
    const { id, head } = await seedCr();
    conflictingBase(head);
    const { prisma, creates, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);

    const out = await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    expect(out.result.status).toBe('success');
    expect(creates).toHaveLength(1);
    expect(updates.filter((u) => u.status === 'failed')).toEqual([]);
    expect(await getBaseConflicts().current(id)).toBeNull();
  });

  it('2.2 the checks at change-request scope on a conflicting target are refused before they run', async () => {
    const { id, head } = await seedCr();
    const tip = conflictingBase(head);
    const { prisma, creates, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);

    await expect(
      executor.execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'local_verification',
        changeRequestId: id,
      }),
    ).rejects.toThrow(REFUSAL);

    expect(updates.map((u) => [u.status, u.errorMessage])).toEqual([['failed', REFUSAL]]);
    expect(await getBaseConflicts().current(id)).toMatchObject({
      source: 'check',
      activityType: 'local_verification',
      targetSha: tip,
      oursSha: head,
      recordIds: creates,
    });
  });

  it('2.2 the checks ask for the merge check outside a phase and never inside one', () => {
    const run = { correlationId: 'corr', changeRequestId: 'cr' };
    expect(checksMergeableBase({ ...run, activityType: 'local_verification' })).toBe(true);
    expect(
      checksMergeableBase({ ...run, activityType: 'local_verification', phaseId: 'phase-1' }),
    ).toBe(false);
    expect(checksMergeableBase({ ...run, activityType: 'cr_reviewer' })).toBe(true);
    expect(checksMergeableBase({ ...run, activityType: 'developer' })).toBe(false);
  });
});
