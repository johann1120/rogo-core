// The final review's fix, delivered (final-review-sends-fixes-to-developer 2.3, 2.4). No
// `phase_committer` follows a developer revise at change-request scope, so the activity commits
// `[CR-<n>] Final review fix` itself, pushes it with the step's own commit, and stamps
// the commit's sha and a fresh functional area check on its record. A fix that asks for a design
// change closes `blocked` instead, and nothing of it is committed. The real ActivityExecutor's
// delivery over a stub Prisma and the in-memory port fakes, as base-mergeable-executor.spec.ts
// runs it.

import type { PrismaClient } from '@prisma/client';
import { storedFileChangesSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { FINAL_FIX_TOLD } from '../../../src/change-requests/core/activities/developer/final-fix.js';
import { nullFileChangesPayload } from '../../../src/change-requests/core/activities/developer/null-payload.js';
import { WORK_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { finalFixCommitMessage } from '../../../src/change-requests/core/domain/code-commit-message.js';
import { parkOfStepOutcome } from '../../../src/change-requests/core/domain/step-park-outcome.js';
import { TOLD_PARAMETERS_KEY } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import type { ActivityExecutor } from '../../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import {
  designChangeAsked,
  isFinalFixDelivery,
  withDesignChangeBlocked,
} from '../../../src/change-requests/infrastructure/agents/execution/final-fix-commit.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

// The change request's functional area list gates it, so the fix is checked against it.
vi.mock(
  '../../../src/change-requests/core/domain/functional-area-list.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../src/change-requests/core/domain/functional-area-list.js')
      >();
    return {
      ...actual,
      currentFunctionalAreaList: () => Promise.resolve({ gated: true, entries: [] }),
    };
  },
);

const RECORD_ID = 'rec-final-fix';

function stubPrisma(): PrismaClient {
  return {
    activityRecord: {
      update: () => Promise.resolve({ id: RECORD_ID, attemptNumber: 1 }),
    },
  } as unknown as PrismaClient;
}

function structured(extra: Record<string, unknown> = {}): AgentResult {
  return {
    status: 'success',
    outputData: {
      shape: 'structured',
      summary: '1 file(s) changed, no test files',
      contractId: 'developer@1',
      payload: {},
      documents: [],
      ...extra,
    },
    artifacts: [],
  };
}

const TOLD = { [TOLD_PARAMETERS_KEY]: { [FINAL_FIX_TOLD]: true } };

function contextOf(cr: ChangeRequest, phase: AgentContext['phase'] = null): AgentContext {
  if (cr.worktreePath === null || cr.featureBranchName === null) throw new Error('no branch');
  return {
    changeRequestId: cr.id,
    changeRequestNumber: cr.crNumber,
    changeRequestSlug: cr.slug,
    changeRequestBranch: cr.featureBranchName,
    repositoryId: cr.repositoryId,
    worktreePath: cr.worktreePath,
    crDocsDir: `${cr.worktreePath}/_rogo/change-requests`,
    stepKey: '09-final-review',
    activityRecordId: RECORD_ID,
    activityType: 'developer',
    phase,
  } as unknown as AgentContext;
}

type Deliver = (
  activityRecordId: string,
  activityType: string,
  context: AgentContext,
  result: AgentResult,
  headAtStart: string | null,
  onPanel: boolean,
) => Promise<Record<string, unknown> | null>;

describe('the final review’s fix, delivered', () => {
  let harness: TestHarness;
  let cr: ChangeRequest;
  let executor: ActivityExecutor;

  beforeEach(async () => {
    harness = buildTestApp();
    cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Name the field', requirements: '# r\n' },
      'tester',
    );
    harness.store.activityRecords.set(RECORD_ID, {
      id: RECORD_ID,
      changeRequestId: cr.id,
      phaseId: null,
      activityType: 'developer',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData: { shape: 'structured' },
      errorMessage: null,
      correlationId: 'c',
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma());
  });
  afterEach(() => {
    resetAllPorts();
  });

  function deliver(context: AgentContext, result: AgentResult) {
    const run = (executor as unknown as { deliver: Deliver }).deliver.bind(executor);
    return run(RECORD_ID, 'developer', context, result, null, false);
  }

  it('the fix’s record carries a commit sha and a functionalAreaCheck', async () => {
    const context = contextOf(cr);
    const git = getGitService() as FakeGitService;
    // The fix's code, uncommitted in the worktree as the developer leaves it.
    await git.writeFile(context.worktreePath, 'src/a.ts', 'export const a = 2;\n');
    const commits = vi.spyOn(git, 'commitAll');
    const pushes = vi.spyOn(git, 'pushBranch');

    const stamp = await deliver(context, structured(TOLD));

    expect(commits.mock.calls.map((call) => call[1])).toContain(finalFixCommitMessage(cr.crNumber));
    expect(pushes).toHaveBeenCalled();
    const record = harness.store.activityRecords.get(RECORD_ID)?.outputData ?? {};
    expect(typeof record['sha']).toBe('string');
    expect(record['committed']).toBe(true);
    expect(record['functionalAreaCheck']).toMatchObject({ phase: [], beforePr: [] });
    // The workflow is handed the same output the record holds.
    expect(stamp).toMatchObject({ sha: record['sha'], committed: true });
  });

  it('a phase’s developer run is not committed here — phase_committer does that', async () => {
    const context = contextOf(cr, {
      phaseId: 'phase-2',
      phaseNumber: 2,
    } as unknown as AgentContext['phase']);
    const commits = vi.spyOn(getGitService(), 'commitAll');
    expect(await deliver(context, structured(TOLD))).toBeNull();
    expect(commits.mock.calls.map((call) => call[1])).not.toContain(
      finalFixCommitMessage(cr.crNumber),
    );
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData?.['sha']).toBeUndefined();
  });

  // 2.3: a fix that asks for a design change applies none of its code — its edits do not wait in
  // the worktree for the next commit to sweep them up.
  it('a design-change fix commits nothing of its code, and its edits leave the worktree', async () => {
    const context = contextOf(cr);
    const git = getGitService() as FakeGitService;
    await git.writeFile(context.worktreePath, 'src/a.ts', 'export const a = 2;\n');
    const commits = vi.spyOn(git, 'commitAll');
    const resets = vi.spyOn(git, 'resetWorktree');
    const blocked = withDesignChangeBlocked(
      structured({ ...TOLD, needsDesignChange: 'The span API has no ERROR status here.' }),
    );
    expect(blocked.status).toBe('blocked');
    expect(blocked.parkOutcome).toEqual({ kind: 'failure', reason: 'design_correction' });

    expect(await deliver(context, blocked)).toBeNull();

    expect(commits.mock.calls.map((call) => call[1])).not.toContain(
      finalFixCommitMessage(cr.crNumber),
    );
    expect(resets).toHaveBeenCalledWith(cr.repositoryId, cr.id, expect.any(String), {
      clean: true,
    });
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData?.['sha']).toBeUndefined();
  });

  it('retains a bound modern design-change report, offers only upstream redo and discards its unapplied edits', async () => {
    const context = {
      ...contextOf(cr),
      generation: 0,
      completionPolicy: WORK_COMPLETION,
      completionInput: { level: 'developer', aggregate: true },
    };
    const payload = {
      ...nullFileChangesPayload('minimal'),
      needsDesignChange: 'The accepted design excludes the required queue.',
    };
    const output = writeDoerDelivery(
      deliveryContract({
        contractId: 'developer@1',
        side: 'doer',
        payloadSchema: storedFileChangesSchema,
      }),
      {
        summary: 'Design change required',
        payload,
        forWorkflow: {
          needsDesignChange: payload.needsDesignChange,
          toldParameters: { [FINAL_FIX_TOLD]: true },
        },
      },
      { identity: { recordId: RECORD_ID, levelId: 'developer' } },
    );
    const blocked = withDesignChangeBlocked(
      { status: 'success', outputData: output, artifacts: [] },
      context,
    );
    const saved = readDelivery(blocked.outputData);
    expect(saved.payload).toEqual(payload);
    expect(saved.completion?.handoff?.assessment).toMatchObject({
      eligible: false,
      transition: 'finish_attempt',
      binding: {
        generation: 0,
        deliveries: [{ level: 'developer', recordId: RECORD_ID }],
        deliveryDigests: [{ recordId: RECORD_ID, digest: saved.delivered.payloadDigest }],
      },
      unresolved: [
        {
          owner: { capability: 'final_fix_design_change', recordId: RECORD_ID },
          permittedWork: [],
          evidence: { state: 'failed', reason: payload.needsDesignChange },
        },
      ],
    });
    if (blocked.parkOutcome === undefined) throw new Error('no final fix park');
    expect(parkOfStepOutcome(blocked.parkOutcome).allowedInputs).toEqual(['redo']);
    const retainedAgain = withDesignChangeBlocked(blocked, context);
    expect(readDelivery(retainedAgain.outputData).completion).toEqual(saved.completion);
    const git = getGitService() as FakeGitService;
    await git.writeFile(context.worktreePath, 'src/unapplied.ts', 'export const abandoned = true;');
    const commits = vi.spyOn(git, 'commitAll');
    const resets = vi.spyOn(git, 'resetWorktree');
    expect(await deliver(context, blocked)).toBeNull();
    expect(commits.mock.calls.map((call) => call[1])).not.toContain(
      finalFixCommitMessage(cr.crNumber),
    );
    expect(resets).toHaveBeenCalledWith(cr.repositoryId, cr.id, expect.any(String), {
      clean: true,
    });
    expect(
      readDelivery(blocked.outputData).completion?.handoff?.assessment.evidence?.[0]?.reason,
    ).toBe(payload.needsDesignChange);
  });

  it('a git failure fails the delivery, which postRun parks as it parks any (`post-run: …`)', async () => {
    const git = getGitService() as FakeGitService;
    await git.writeFile(contextOf(cr).worktreePath, 'src/a.ts', 'export const a = 2;\n');
    vi.spyOn(git, 'pushBranch').mockRejectedValue(new Error('remote hung up'));
    await expect(deliver(contextOf(cr), structured(TOLD))).rejects.toThrow('remote hung up');
  });
});

describe('needsDesignChange blocks the gate', () => {
  const asks = structured({
    ...TOLD,
    needsDesignChange: 'The fix needs a queue the design rules out.',
  });

  it('an accepted delivery that asks for a design change closes blocked, naming the reason', () => {
    const blocked = withDesignChangeBlocked(asks);
    expect(blocked.status).toBe('blocked');
    expect(blocked.errorMessage).toMatch(/needs a design change/);
    expect(blocked.errorMessage).toMatch(/a queue the design rules out/);
    // The blocked result is no fix to commit.
    expect(isFinalFixDelivery({ phase: null } as AgentContext, blocked)).toBe(false);
  });

  it('any other delivery is left as it is', () => {
    expect(withDesignChangeBlocked(structured(TOLD))).toEqual(structured(TOLD));
    expect(designChangeAsked({ ...asks, status: 'failed' })).toBeNull();
  });
});
