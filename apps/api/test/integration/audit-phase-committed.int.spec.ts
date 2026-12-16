// `phase.committed` from the phase committer (_plans/cr-retro/detailed-design.md §4, 1.8b):
// the phase's own files and line counts from its `parent..sha` range, the scope fields from
// the CR's cumulative verdict, once per commit — nothing when nothing was committed — and a
// commit that goes exactly as it would when the emitter throws.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type AuditEventInput, phaseCommittedPayloadSchema } from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { commitHandler } from '../../src/change-requests/infrastructure/agents/system/commit.js';
import {
  type IAuditEmitter,
  registerAuditEmitter,
} from '../../src/platform/core/ports/AuditEmitter.port.js';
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

// The phase's own range: two files, one of them outside the CR's area.
const ROWS: ChangedFile[] = [
  { path: 'apps/api/src/run.ts', op: 'M', additions: 12, deletions: 3 },
  { path: 'docs/guide.md', op: 'A', additions: 40, deletions: 0 },
];

// The CR's whole diff against its target — an earlier phase's file included, which is what
// makes the scope fields cumulative.
function diffFor(paths: string[]): string {
  return paths
    .map((p) => `diff --git a/${p} b/${p}\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,1 @@\n+x`)
    .join('\n');
}
const CR_DIFF = diffFor(['apps/api/src/run.ts', 'docs/guide.md', 'scripts/earlier.sh']);

class ThrowingAuditEmitter implements IAuditEmitter {
  calls = 0;
  emit(_event: AuditEventInput): void {
    this.calls += 1;
    throw new Error('the record is down');
  }
}

function gitStub(over: Partial<Record<keyof IGitService, unknown>> = {}): IGitService {
  return {
    commitAll: () => Promise.resolve({ committed: true, sha: SHA }),
    pushBranch: () => Promise.resolve(),
    diff: () => Promise.resolve(CR_DIFF),
    commitParent: () => Promise.resolve(PARENT),
    changedFiles: () => Promise.resolve(ROWS),
    fileDiff: () => Promise.resolve({ diff: '', truncated: false }),
    ...over,
  } as unknown as IGitService;
}

describe('phase_committer — the phase.committed fact', () => {
  let harness: TestHarness;
  let worktree: string;

  beforeEach(async () => {
    harness = buildTestApp();
    worktree = await mkdtemp(path.join(tmpdir(), 'commit-fact-'));
    await mkdir(path.join(worktree, '_rogo'), { recursive: true });
    await writeFile(path.join(worktree, '_rogo', 'policy.yaml'), 'crossCutting: false\n', 'utf8');
    await mkdir(path.join(worktree, 'apps/api/_rogo'), { recursive: true });
    await writeFile(
      path.join(worktree, 'apps/api/_rogo', 'policy.yaml'),
      'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
      'utf8',
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function context(): Promise<AgentContext> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Fact test', requirements: 'x' },
      'tester',
    );
    const phase = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 2,
      phaseName: 'the phase',
      description: 'the phase',
    });
    return {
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
      crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-fact-test'),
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
        phaseNumber: 2,
        totalPhases: 2,
        description: 'the phase',
        // Planned but untouched: one coherence breach.
        files: ['apps/api/src/planned.ts'],
        steps: [],
      },
      areas: { primary: 'engine', touched: [] },
      agentConfig: CONFIG,
    };
  }

  it('is emitted once: the phase range for files and lines, the CR verdict for scope', async () => {
    const ctx = await context();

    const result = await commitHandler(ctx, gitStub());

    expect(result.status).toBe('success');
    const facts = harness.audit.ofType('phase.committed');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.subject).toEqual({
      changeRequestId: ctx.changeRequestId,
      activityRecordId: 'rec-1',
      activityType: 'phase_committer',
      phaseId: ctx.phase?.phaseId,
    });
    expect(facts[0]?.correlationId).toBe('corr-1');
    expect(facts[0]?.payload).toEqual({
      phaseId: ctx.phase?.phaseId,
      commitSha: SHA,
      files: ['apps/api/src/run.ts', 'docs/guide.md'],
      filesTotal: 2,
      additions: 52,
      deletions: 3,
      outOfScope: ['docs/guide.md', 'scripts/earlier.sh'],
      outOfScopeTotal: 2,
      unexpectedAreas: ['unclaimed'],
      coherenceBreaches: 1,
    });
    expect(phaseCommittedPayloadSchema.safeParse(facts[0]?.payload).success).toBe(true);
  });

  it('says it could not read the phase files rather than inventing them', async () => {
    const ctx = await context();

    await commitHandler(
      ctx,
      gitStub({ changedFiles: () => Promise.reject(new Error('git exploded')) }),
    );

    expect(harness.audit.ofType('phase.committed')[0]?.payload).toMatchObject({
      files: [],
      filesTotal: 0,
      truncated: true,
    });
  });

  it('emits nothing when there was nothing to commit', async () => {
    const ctx = await context();

    const result = await commitHandler(
      ctx,
      gitStub({ commitAll: () => Promise.resolve({ committed: false, sha: null }) }),
    );

    expect(result.status).toBe('success');
    expect(harness.audit.ofType('phase.committed')).toEqual([]);
  });

  it('commits exactly as it would when the emitter throws', async () => {
    const ctx = await context();
    const expected = await commitHandler(ctx, gitStub());
    const throwing = new ThrowingAuditEmitter();
    registerAuditEmitter(throwing);

    const result = await commitHandler(ctx, gitStub());

    expect(throwing.calls).toBe(1);
    expect(result).toEqual(expected);
  });
});
