// The two activities that write `plan.yaml` mid-run (Phase 2,
// `plan-phases-and-steps.md` Design §2): `transition-phase-state` stamps a
// phase's (and, at the edges, the plan's) status into the file;
// `synthesize-phases` rewrites the whole file from the new submission on a
// reset. Both are best-effort against the plan file — neither ever fails the
// underlying transition when the file is missing or malformed.

import type { PlanFile } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/index.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { makeSynthesizePhasesFn } from '../../../src/change-requests/infrastructure/temporal/activities/synthesize-phases.js';
import { makeTransitionPhaseStateFn } from '../../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import type { ChangeRequest, Repository } from '../../../src/shared/core/domain/types.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { workerPortsFromRegistry } from '../../../src/shared/infrastructure/temporal/worker-ports.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000520';
const CORR = 'corr-plan-file';

function seedCr(harness: TestHarness): void {
  const repo: Repository = {
    id: TEST_IDS.repositoryId,
    projectId: 'proj-1',
    name: 'demo-repo',
    description: null,
    repoUrl: 'file:///tmp/demo.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
  harness.store.repositories.set(repo.id, repo);
  const cr: ChangeRequest = {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 520,
    slug: 'cr-520',
    title: 'plan file activities',
    description: null,
    status: 'implementation',
    kind: null,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: 'feature/cr-520-cr-520',
    worktreePath: '/fake/wt',
    prUrl: null,
    createdBy: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
    revision: 0,
  };
  harness.store.changeRequests.set(CR_ID, cr);
}

function samplePlan(overrides: Partial<PlanFile> = {}): PlanFile {
  return {
    version: 1,
    cr: 'CR-520',
    summary: 'Two phases',
    status: 'planned',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'pending',
        satisfies: ['R1'],
        files: ['src/a.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'Do it',
            does: ['Act'],
            files: ['src/a.ts'],
            doneMeans: ['Done'],
            after: [],
            status: 'pending',
          },
        ],
      },
      {
        id: 'P2',
        title: 'Phase two',
        status: 'pending',
        satisfies: ['R2'],
        files: ['src/b.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'Do it too',
            does: ['Act'],
            files: ['src/b.ts'],
            doneMeans: ['Done'],
            after: [],
            status: 'pending',
          },
        ],
      },
    ],
    ...overrides,
  };
}

async function crDocsDir(): Promise<string> {
  const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, CR_ID);
  return `${worktreePath}/${crDocsDirRel(520, 'cr-520')}`;
}

describe('transition-phase-state — plan.yaml', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seedCr(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('stamps the phase status into the file, and the plan in_progress on the first start', async () => {
    const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, CR_ID);
    const dir = await crDocsDir();
    await getPlanFileStore().write(worktreePath, dir, samplePlan(), CR_ID);
    const phase = await getPhaseService().create({
      changeRequestId: CR_ID,
      phaseNumber: 1,
      phaseName: 'Phase one',
    });

    await makeTransitionPhaseStateFn(workerPortsFromRegistry())({
      correlationId: CORR,
      phaseId: phase.id,
      expectedFrom: 'pending',
      toStatus: 'in_progress',
    });

    const plan = await getPlanFileStore().read(worktreePath, dir, CR_ID);
    expect(plan?.status).toBe('in_progress');
    expect(plan?.phases[0]?.status).toBe('in_progress');
    expect(plan?.phases[1]?.status).toBe('pending');
  });

  it('marks the plan completed when the last phase closes', async () => {
    const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, CR_ID);
    const dir = await crDocsDir();
    await getPlanFileStore().write(
      worktreePath,
      dir,
      samplePlan({
        status: 'in_progress',
        phases: samplePlan().phases.map((p, i) => (i === 0 ? { ...p, status: 'completed' } : p)),
      }),
      CR_ID,
    );
    const phase = await getPhaseService().create({
      changeRequestId: CR_ID,
      phaseNumber: 2,
      phaseName: 'Phase two',
    });
    await getPhaseService().updateStatus(phase.id, 'in_progress');

    await makeTransitionPhaseStateFn(workerPortsFromRegistry())({
      correlationId: CORR,
      phaseId: phase.id,
      expectedFrom: 'in_progress',
      toStatus: 'completed',
    });

    const plan = await getPlanFileStore().read(worktreePath, dir, CR_ID);
    expect(plan?.phases[1]?.status).toBe('completed');
    expect(plan?.status).toBe('completed');
  });

  it('never fails the transition when there is no plan file yet', async () => {
    const phase = await getPhaseService().create({
      changeRequestId: CR_ID,
      phaseNumber: 1,
      phaseName: 'Phase one',
    });
    await expect(
      makeTransitionPhaseStateFn(workerPortsFromRegistry())({
        correlationId: CORR,
        phaseId: phase.id,
        expectedFrom: 'pending',
        toStatus: 'in_progress',
      }),
    ).resolves.toEqual({ changed: true });
    expect((await getPhaseService().findById(phase.id))?.status).toBe('in_progress');
  });
});

describe('synthesize-phases — plan.yaml reset', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seedCr(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('rewrites the file from the new submission, every phase and step pending', async () => {
    const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, CR_ID);
    const dir = await crDocsDir();
    // A stale file from before the redo — every phase/step already moved on.
    await getPlanFileStore().write(
      worktreePath,
      dir,
      samplePlan({
        status: 'completed',
        phases: samplePlan().phases.map((p) => ({ ...p, status: 'completed' })),
      }),
      CR_ID,
    );

    await makeSynthesizePhasesFn(workerPortsFromRegistry())({
      correlationId: CORR,
      changeRequestId: CR_ID,
      producerOutput: {
        summary: 'Re-submitted after a redo',
        phases: [
          {
            id: 'P1',
            title: 'Phase one, redone',
            delivers: ['The whole path.'],
            files: [{ path: 'src/a.ts', status: 'existing' }],
            after: [],
            beyondCode: [],
            satisfies: ['R1'],
            steps: [
              {
                id: 'S1',
                title: 'Do it again',
                does: ['Act'],
                files: ['src/a.ts'],
                doneMeans: ['Done'],
                after: [],
              },
            ],
          },
        ],
        documentConformance: [],
      },
      reset: true,
    });

    const plan = await getPlanFileStore().read(worktreePath, dir, CR_ID);
    expect(plan?.summary).toBe('Re-submitted after a redo');
    expect(plan?.status).toBe('planned');
    expect(plan?.phases).toHaveLength(1);
    expect(plan?.phases[0]?.status).toBe('pending');
    expect(plan?.phases[0]?.steps[0]?.status).toBe('pending');
  });

  it('leaves the file alone when the redo target has no valid submission yet', async () => {
    const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, CR_ID);
    const dir = await crDocsDir();
    await getPlanFileStore().write(worktreePath, dir, samplePlan(), CR_ID);

    await makeSynthesizePhasesFn(workerPortsFromRegistry())({
      correlationId: CORR,
      changeRequestId: CR_ID,
      producerOutput: null,
      reset: true,
    });

    const plan = await getPlanFileStore().read(worktreePath, dir, CR_ID);
    expect(plan?.summary).toBe('Two phases');
  });
});
