// The executor's part in a redo (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a):
// it writes the head each activity starts from before anything runs or is provisioned, and it
// refuses every activity of a change request whose newest redo could not be prepared. The real
// ActivityExecutor over a stub Prisma and the in-memory port fakes, as
// execute-activity-abort.spec.ts runs it; the fake executor the integration suite uses, beside.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import type { GatherContextParams } from '../../../src/change-requests/core/domain/inputs.js';
import { FakeRequestFiles } from '../../../src/change-requests/core/ports/__fakes__/FakeRequestFiles.js';
import { getActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getBaseConflicts } from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import {
  getContextGatherer,
  registerContextGatherer,
} from '../../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getRedoRequests } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import { registerRequestFiles } from '../../../src/change-requests/core/ports/RequestFiles.port.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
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
import type { TestRedoRequests } from '../../_helpers/store-records.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

interface Created {
  data: { id: string; headAtStart?: string | null };
}

interface RecordWrite {
  status?: string;
  errorMessage?: string | null;
}

function row(id: string): { id: string; attemptNumber: number } {
  return { id, attemptNumber: 1 };
}

// The calls in the order they happened, and the record the executor created.
function stubPrisma(log: string[]): {
  prisma: PrismaClient;
  created: () => Created | undefined;
  updates: RecordWrite[];
} {
  let created: Created | undefined;
  const updates: RecordWrite[] = [];
  const prisma = {
    activityRecord: {
      create: (args: Created) => {
        log.push('record.create');
        created = args;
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
  return { prisma, created: () => created, updates };
}

async function seedCrWithCommit(): Promise<{ id: string; head: string }> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add health probe', requirements: '# r\n' },
    'tester',
  );
  if (cr.worktreePath === null) throw new Error('no worktree');
  const git = getGitService();
  await git.writeFile(cr.worktreePath, 'src/a.ts', 'export const a = 1;\n');
  const { sha } = await git.commitAll(cr.worktreePath, 'the first commit');
  if (sha === null) throw new Error('nothing committed');
  return { id: cr.id, head: sha };
}

// The target moves on origin and a merge of it into `head` conflicts in these files (one
// file-level conflict each), as the fake git is told to answer.
function conflictingTarget(head: string, files: string[]): string {
  const git = getGitService() as FakeGitService;
  const tip = git.landOnOrigin(TEST_IDS.repositoryId, 'develop', 'chore: develop moved');
  git.conflicted = files.map((path) => ({
    path,
    kind: 'deleted_theirs',
    oursPath: null,
    theirsPath: null,
    base: 'b\n',
    ours: `${head}\n`,
    theirs: null,
    marked: null,
  }));
  return tip;
}

// Logs every worktree-HEAD read and every gather, over the harness's own fakes.
function watch(log: string[]): void {
  const git = getGitService();
  const watched: IGitService = new Proxy(git, {
    get(target, prop, receiver) {
      if (prop === 'worktreeHead') {
        return (repoId: string, crId: string) => {
          log.push('git.worktreeHead');
          return target.worktreeHead(repoId, crId);
        };
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  registerGitService(watched);
  const gatherer = getContextGatherer();
  registerContextGatherer({
    gather: (params: GatherContextParams) => {
      log.push('context.gather');
      return gatherer.gather(params);
    },
  });
}

// An agent that commits on the branch, as a step does, and says so in the log.
function committingAgent(log: string[]): void {
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
    execute: async (ctx): Promise<AgentResult> => {
      log.push('agent.run');
      await getGitService().writeFile(ctx.worktreePath, 'src/b.ts', 'export const b = 2;\n');
      await getGitService().commitAll(ctx.worktreePath, 'the step’s own commit');
      return {
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      };
    },
  }));
}

describe('the executor in a redo (stage 4, 9a)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('writes head_at_start with the record, before the context is gathered or the agent runs', async () => {
    const { id, head } = await seedCrWithCommit();
    const log: string[] = [];
    watch(log);
    committingAgent(log);
    const { prisma, created } = stubPrisma(log);
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);

    const out = await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    expect(out.result.status).toBe('success');
    expect(created()?.data.headAtStart).toBe(head);
    expect(log.slice(0, 4)).toEqual([
      'git.worktreeHead',
      'record.create',
      'context.gather',
      'agent.run',
    ]);
    // The step moved the branch; the record still says where it started.
    expect(await getGitService().worktreeHead(TEST_IDS.repositoryId, id)).not.toBe(head);
  });

  it('places the files of the request before the context is gathered', async () => {
    const { id } = await seedCrWithCommit();
    const log: string[] = [];
    watch(log);
    committingAgent(log);
    const files = new FakeRequestFiles();
    files.place = (cr) => {
      log.push(`files.place ${cr.id}`);
      return Promise.resolve();
    };
    registerRequestFiles(files);
    const { prisma } = stubPrisma(log);
    await executorOver(new FakeEventPublisher(harness.store), prisma).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    expect(log.indexOf(`files.place ${id}`)).toBeGreaterThan(-1);
    expect(log.indexOf(`files.place ${id}`)).toBeLessThan(log.indexOf('context.gather'));
  });

  it('refuses every activity while the newest redo’s update from main conflicted', async () => {
    const { id, head } = await seedCrWithCommit();
    const log: string[] = [];
    watch(log);
    committingAgent(log);
    // The redo's update conflicted, and the clone still shows the target conflicting with the
    // head the redo returned to: the refusal is the merge conflict's (merge-conflict-with-main
    // 1.8, a deliberate change to this row's reason).
    const tip = conflictingTarget(head, ['src/a.ts', 'README.md']);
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
    await getRedoRequests().keepHeadBefore(redo.id, 'h-before');
    await getRedoRequests().stamp(redo.id, {
      outcome: 'update_conflicted',
      conflict: ['src/a.ts', 'README.md'],
    });
    const { prisma, created, updates } = stubPrisma(log);
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);

    for (const activityType of ['solution_architect', 'design_review_l1']) {
      await expect(
        executor.execute({
          correlationId: `corr_${fakeUuid()}`,
          activityType,
          changeRequestId: id,
        }),
      ).rejects.toThrow('Merge conflict with develop in src/a.ts, README.md');
    }
    // A step that cannot run is a step that ran and failed: its record says why.
    expect(created()).toBeDefined();
    expect(updates.map((u) => [u.status, u.errorMessage])).toEqual([
      ['failed', 'Merge conflict with develop in src/a.ts, README.md'],
      ['failed', 'Merge conflict with develop in src/a.ts, README.md'],
    ]);
    expect(log).not.toContain('context.gather');
    expect(log).not.toContain('agent.run');
    // One merge conflict, the redo's, with both refused records.
    expect(await getBaseConflicts().current(id)).toMatchObject({
      source: 'redo',
      redoRequestId: redo.id,
      targetSha: tip,
      oursSha: head,
      files: ['src/a.ts', 'README.md'],
    });
    expect((await getBaseConflicts().current(id))?.recordIds).toHaveLength(2);

    // A new redo supersedes it, and work runs again.
    await getRedoRequests().create({
      changeRequestId: id,
      stepIndex: 2,
      phaseId: null,
      stepKey: 'default-cr-2--',
      label: 'Solution Architect',
      instructions: null,
      updateBase: false,
      replaces: {},
      requestedBy: 'tester',
    });
    const out = await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    expect(out.result.status).toBe('success');
    expect((getRedoRequests() as TestRedoRequests).rows.size).toBe(2);
  });

  it('the fake executor the integration suite runs does the same', async () => {
    const { id, head } = await seedCrWithCommit();
    const out = await getActivityExecutor().execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    expect(harness.store.activityRecords.get(out.activityRecordId)?.headAtStart).toBe(head);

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
    await getRedoRequests().stamp(redo.id, { outcome: 'update_conflicted', conflict: ['x.ts'] });
    // The merge cannot be read as a conflict now: the redo's own reason stands.
    await expect(
      getActivityExecutor().execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'solution_architect',
        changeRequestId: id,
      }),
    ).rejects.toThrow('Update from main conflicted in x.ts');
    // Its record says why, as the real executor's does (merge-conflict-with-main 0.4).
    const failed = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === id && r.status === 'failed',
    );
    expect(failed.map((r) => r.errorMessage)).toEqual(['Update from main conflicted in x.ts']);

    // It can: the merge conflict's reason (1.8).
    conflictingTarget(head, ['x.ts']);
    await expect(
      getActivityExecutor().execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'solution_architect',
        changeRequestId: id,
      }),
    ).rejects.toThrow('Merge conflict with develop in x.ts');
    expect((await getBaseConflicts().current(id))?.source).toBe('redo');
  });
});
