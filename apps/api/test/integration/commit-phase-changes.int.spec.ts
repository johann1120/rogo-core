// The phase committer captures what its commit changed while the worktree
// still exists (activity-cards-rework Phase 3): the exact `parent..sha`
// range, every file with its pipeline flag, and the code files' diffs capped
// at 1 MB — written through the port, never Prisma directly.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { PHASE_DIFF_BYTE_CAP } from '../../src/change-requests/core/domain/phase-changes.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { commitHandler } from '../../src/change-requests/infrastructure/agents/system/commit.js';
import { getLogger } from '../../src/logger.js';
import type { ChangedFile, IGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  buildTestApp,
  recordedBranch,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const CONFIG: AgentConfig = {
  id: '00000000-0000-4000-8000-000000000012',
  name: 'system',
  type: 'system',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

const SHA = 'a'.repeat(40);
const PARENT = 'b'.repeat(40);

const ROWS: ChangedFile[] = [
  { path: 'README.md', op: 'M', additions: 5, deletions: 0 },
  { path: '_rogo/change-requests/CR-1/steps/s/output.md', op: 'A', additions: 40, deletions: 0 },
  { path: 'src/big.ts', op: 'A', additions: 1, deletions: 0 },
];

// Only what the commit handler calls. `fileDiff` hands back a diff big
// enough that two of them cross the byte cap.
function gitStub(perFileBytes: number): IGitService {
  return {
    commitAll: () => Promise.resolve({ committed: true, sha: SHA }),
    pushBranch: () => Promise.resolve(),
    diff: () => Promise.resolve(''),
    commitParent: () => Promise.resolve(PARENT),
    changedFiles: () => Promise.resolve(ROWS),
    fileDiff: (_r: string, _c: string, _f: string, _t: string | null, relPath: string) =>
      Promise.resolve({
        diff: `diff --git a/${relPath} b/${relPath}\n${'+x'.repeat(perFileBytes / 2)}\n`,
        truncated: false,
      }),
  } as unknown as IGitService;
}

describe('phase_committer — captured phase changes', () => {
  let harness: TestHarness;
  let worktree: string;

  beforeEach(async () => {
    harness = buildTestApp();
    worktree = await mkdtemp(path.join(tmpdir(), 'commit-changes-'));
    await mkdir(path.join(worktree, '_rogo'), { recursive: true });
    await writeFile(path.join(worktree, '_rogo', 'policy.yaml'), 'crossCutting: false\n', 'utf8');
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function context(): Promise<{ ctx: AgentContext; phaseId: string }> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Capture test', requirements: 'x' },
      'tester',
    );
    const phase = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'the phase',
      description: 'the phase',
    });
    return {
      phaseId: phase.id,
      ctx: {
        correlationId: 'corr-1',
        activityType: 'phase_committer',
        activityRecordId: 'rec-1',
        changeRequestId: cr.id,
        changeRequestNumber: cr.crNumber,
        changeRequestTitle: cr.title,
        changeRequestSlug: cr.slug,
        changeRequestBranch: recordedBranch(cr),
        repositoryId: TEST_IDS.repositoryId,
        repositoryName: 'repo',
        worktreePath: worktree,
        crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-capture-test'),
        stepKey: 'step-1/cycle-1',
        activityRole: 'committer',
        activityOutputShape: 'system_result',
        structuredContract: null,
        files: { requirements: null, design: null, plan: null, phasePlan: null },
        priorOutputs: {},
        stepParameters: {},
        decisionMemory: [],
        documents: null,
        reviewComments: [],
        history: '',
        phase: {
          phaseId: phase.id,
          phaseNumber: 1,
          totalPhases: 1,
          description: 'the phase',
          files: [],
          steps: [],
        },
        areas: null,
        agentConfig: CONFIG,
      },
    };
  }

  // _plans/cr-lands-as-one-commit.md 1.4 and 3.1: the phase's one code commit says what the phase
  // changed (never a step key), and it is the push: a step delivery makes none.
  it('commits once with the phase’s message, no step key, and pushes the branch once', async () => {
    const { ctx } = await context();
    const commits: string[] = [];
    const pushes: string[] = [];
    const git = {
      ...gitStub(200),
      commitAll: (_wt: string, message: string) => {
        commits.push(message);
        return Promise.resolve({ committed: true, sha: SHA });
      },
      pushBranch: (_r: string, _u: string, branch: string) => {
        pushes.push(branch);
        return Promise.resolve();
      },
    } as unknown as IGitService;
    await commitHandler(ctx, git);
    expect(commits).toEqual([`[CR-${String(ctx.changeRequestNumber)}] Phase 1: the phase`]);
    expect(pushes).toEqual([ctx.changeRequestBranch]);
  });

  it('records the parent, the sha, every file with its pipeline flag, and the code diffs', async () => {
    const { ctx, phaseId } = await context();
    const result = await commitHandler(ctx, gitStub(200));
    expect(result.status).toBe('success');

    const captured = harness.store.phaseChanges.get(phaseId);
    expect(captured).toBeDefined();
    expect(captured?.parentSha).toBe(PARENT);
    expect(captured?.sha).toBe(SHA);
    expect(captured?.files.map((f) => [f.path, f.pipeline])).toEqual([
      ['README.md', false],
      ['_rogo/change-requests/CR-1/steps/s/output.md', true],
      ['src/big.ts', false],
    ]);
    // Code files only — the pipeline record has no section.
    expect(captured?.diff).toContain('diff --git a/README.md');
    expect(captured?.diff).toContain('diff --git a/src/big.ts');
    expect(captured?.diff).not.toContain('output.md');
    expect(captured?.truncated).toBe(false);
  });

  it("logs the commit's outcome with its sha, branch and files (run-logging 7.3)", async () => {
    const { ctx } = await context();
    const info = vi.spyOn(getLogger(), 'info');
    try {
      await commitHandler(ctx, gitStub(200));
      const line = info.mock.calls.find(([, msg]) => msg === 'phase_committer.committed');
      expect(line?.[0]).toMatchObject({
        committed: true,
        sha: SHA,
        files: 3,
        paths: ['README.md', '_rogo/change-requests/CR-1/steps/s/output.md', 'src/big.ts'],
      });
      expect(line?.[0]).toHaveProperty('branch');
    } finally {
      info.mockRestore();
    }
  });

  it('caps the concatenated diff at 1 MB and says so', async () => {
    const { ctx, phaseId } = await context();
    await commitHandler(ctx, gitStub(PHASE_DIFF_BYTE_CAP * 0.75));
    const captured = harness.store.phaseChanges.get(phaseId);
    expect(captured?.truncated).toBe(true);
    expect(Buffer.byteLength(captured?.diff ?? '', 'utf8')).toBeLessThanOrEqual(
      PHASE_DIFF_BYTE_CAP,
    );
    // The first file fit; the second crossed the cap and was dropped whole.
    expect(captured?.diff).toContain('diff --git a/README.md');
    expect(captured?.diff).not.toContain('diff --git a/src/big.ts');
  });
});
