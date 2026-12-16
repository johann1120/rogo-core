// SystemAgent + handlers (Phase 8). Exercises the verify handler's verdict
// mapping (the gate-validator contract — P8-D4) and the cr_closer handler's
// integrate → persist prUrl ordering, worktree left for the workflow (P8-D5/D7),
// through the real SystemAgent so BaseAgent's session bracket runs too.

// Widen the typed ActivityOutput union to a Record for key-level asserts.
const rec = (o: unknown): Record<string, unknown> => (o ?? {}) as Record<string, unknown>;

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  SystemAgent,
  type SystemHandler,
} from '../../src/agent-execution/infrastructure/agents/system-agent.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { RESULT_MD, stepFileRel } from '../../src/change-requests/core/deliverables/index.js';
import {
  type IntegrationReviewResult,
  integrationDecisionOf,
} from '../../src/change-requests/core/domain/activity-output.js';
import { BASE_CONFLICT_REASON } from '../../src/change-requests/core/domain/base-conflict.js';
import { contextRequirementsSchema } from '../../src/change-requests/core/domain/context-requirement-schema.js';
import {
  collectPriorOutput,
  namedPriorOutputDirectives,
} from '../../src/change-requests/core/domain/prior-output.js';
import {
  at,
  crFacts,
  eventRow,
} from '../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { currentStep } from '../../src/change-requests/core/pipeline/in-flight/current-step.js';
import { decide } from '../../src/change-requests/core/pipeline/in-flight/rules/index.js';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import type {
  IChangeIntegrator,
  IntegrateParams,
} from '../../src/change-requests/core/ports/ChangeIntegrator.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import type { VerificationResult } from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import { recordVerdictOnActivity } from '../../src/change-requests/core/reconcile/project-verdict.js';
import { closeCrHandler } from '../../src/change-requests/infrastructure/agents/system/close-cr.js';
import { verifyHandler } from '../../src/change-requests/infrastructure/agents/system/verify.js';
import { mapVerdict } from '../../src/change-requests/infrastructure/temporal/workflows/human-resolver.js';
import { getLogger } from '../../src/logger.js';
import { getRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import {
  GIT_PUSH_MAX_RETRIES,
  GITHUB_MERGE_ATTEMPTS,
} from '../../src/platform/core/domain/settings/review-and-ship.js';
import { getFrozenSettings } from '../../src/platform/core/ports/FrozenSettings.port.js';
import {
  FakeChangeIntegrator,
  FakeIntegratorResolver,
} from '../../src/shared/core/ports/__fakes__/FakeChangeIntegrator.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeVerificationRunner } from '../../src/shared/core/ports/__fakes__/FakeVerificationRunner.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { materializeCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const config: AgentConfig = {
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

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'local_verification',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 42,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-42-title',
    repositoryId: TEST_IDS.repositoryId,
    repositoryName: 'repo',
    worktreePath: '/fake/repos/repo-1/worktrees/cr-1',
    crDocsDir: '/fake/repos/repo-1/worktrees/cr-1/_rogo/change-requests/CR-42-title',
    activityRole: 'verifier',
    activityOutputShape: 'system_result',
    structuredContract: null,
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: {
      phaseId: 'ph-1',
      phaseNumber: 1,
      totalPhases: 1,
      description: 'd',
      files: [],
      steps: [],
    },
    areas: null,
    agentConfig: config,
    ...over,
  };
}

// Hoisted to module scope (unicorn/consistent-function-scoping) — none close
// over describe-scoped state.
function verifyAgent(runner: FakeVerificationRunner): SystemAgent {
  const handlers = new Map<string, SystemHandler>([
    ['local_verification', (c) => verifyHandler(c, runner)],
  ]);
  return new SystemAgent(config, handlers);
}

// Seeds a CR row + a live worktree the closer can remove.
async function seedCrWithWorktree(autoMerge?: boolean): Promise<string> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'close me',
      requirements: '# r',
      ...(autoMerge !== undefined && { autoMerge }),
    },
    null,
  );
  return cr.id;
}

function closerAgent(resolver: FakeIntegratorResolver): SystemAgent {
  const handlers = new Map<string, SystemHandler>([
    ['cr_closer', (c) => closeCrHandler(c, resolver)],
  ]);
  return new SystemAgent(config, handlers);
}

// A verify run whose install failed with this output (the runner stops there).
function failedInstall(outputTail: string): () => Partial<VerificationResult> {
  return () => ({
    packageManager: 'npm',
    checks: [{ name: 'install', command: 'npm ci', exitCode: 1, ok: false, outputTail }],
  });
}

describe('SystemAgent — local_verification (verify handler)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('no package.json → skip-succeeds with decision approved', async () => {
    const runner = new FakeVerificationRunner(() => ({ skipped: 'no package.json', checks: [] }));
    const result = await verifyAgent(runner).execute(ctx());

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['decision']).toBe('approved');
    expect(rec(result.outputData)['skipped']).toBe('no package.json');
    expect(harness.store.agentSessions.size).toBe(1); // BaseAgent session bracket
    expect(runner.calls[0]?.worktreePath).toBe('/fake/repos/repo-1/worktrees/cr-1');
  });

  // pipeline-efficiency #10 — the report names what passed, so the phase
  // gate's reviewer, told this round's result, knows which checks not to redo.
  it('all checks pass → decision approved, comments name the commands that passed', async () => {
    const runner = new FakeVerificationRunner(() => ({
      packageManager: 'pnpm',
      checks: [{ name: 'lint', command: 'pnpm run lint', exitCode: 0, ok: true, outputTail: '' }],
    }));
    const result = await verifyAgent(runner).execute(ctx());

    expect(rec(result.outputData)['decision']).toBe('approved');
    expect(rec(result.outputData)['comments']).toBe('$ pnpm run lint (exit 0)');
  });

  it('a failing check → decision rejected, comments carry the failing tail', async () => {
    const runner = new FakeVerificationRunner(() => ({
      packageManager: 'pnpm',
      checks: [
        {
          name: 'typecheck',
          command: 'pnpm run typecheck',
          exitCode: 2,
          ok: false,
          outputTail: 'TS2304: Cannot find name foo',
        },
      ],
    }));
    const result = await verifyAgent(runner).execute(ctx());

    expect(result.status).toBe('success'); // a reject is NOT a step failure (P8-D4)
    expect(rec(result.outputData)['decision']).toBe('rejected');
    expect(String(rec(result.outputData)['comments'])).toContain('TS2304');
  });

  // review-gate-robustness 5a — prod CR-1's first dev-gate cycle: `npm ci`
  // failed E401 on a registry token the worker did not have, and the
  // developer was sent the log as a rejection it could do nothing about.

  it('an install that failed on registry auth parks the step with that line', async () => {
    const runner = new FakeVerificationRunner(
      failedInstall('npm error code E401\nnpm error Unable to authenticate, need: Basic realm'),
    );
    const result = await verifyAgent(runner).execute(ctx());

    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toBe(
      'npm ci failed on the environment, not the change: npm error code E401',
    );
    expect(rec(result.outputData)['decision']).toBeUndefined();
  });

  it.each([
    [
      'pnpm, a 403 from the registry',
      ' ERR_PNPM_FETCH_403  GET https://registry/x: Forbidden - 403',
    ],
    ['no DNS for the registry', 'npm error code ENOTFOUND'],
    ['a dropped connection', 'npm error code ECONNRESET'],
  ])('parks on %s', async (_label, line) => {
    const result = await verifyAgent(new FakeVerificationRunner(failedInstall(line))).execute(
      ctx(),
    );
    expect(result.status).toBe('blocked');
  });

  it('a lockfile out of sync stays a rejection, even beside a network line', async () => {
    const runner = new FakeVerificationRunner(
      failedInstall(
        ' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile"\nETIMEDOUT fetching metadata',
      ),
    );
    const result = await verifyAgent(runner).execute(ctx());

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['decision']).toBe('rejected');
  });

  it('any other install failure stays a rejection', async () => {
    const result = await verifyAgent(
      new FakeVerificationRunner(failedInstall('npm error code ERESOLVE')),
    ).execute(ctx());
    expect(rec(result.outputData)['decision']).toBe('rejected');
  });

  // governed-repo-secrets 7d — the runner finds the repo's env file by the CR.
  it("tells the runner whose worktree this is, so its repository's env file reaches the commands", async () => {
    const runner = new FakeVerificationRunner(() => ({ packageManager: 'pnpm', checks: [] }));
    await verifyAgent(runner).execute(ctx());
    expect(runner.calls[0]?.options?.changeRequestId).toBe(ctx().changeRequestId);
  });
});

// The merge gate is OPT-IN: only a person's approval (or the Null agent's
// stand-in) integrates. Every closer test that expects a merge has to say so
// explicitly — that is the point, not boilerplate. The closer is TOLD the
// decision (`stepParameters.integration`, closer-lands-on-workflow-verdict):
// each case gives the decision the workflow keeps from integration_review's
// raw result (`integrationDecisionOf`), never an activity record.
const told = (result: IntegrationReviewResult | undefined) => ({
  integration: integrationDecisionOf(result),
});
// A person's verdict as the workflow settles it: `mapVerdict`, then `byPerson`.
const byPerson = (outcome: 'approved' | 'rejected', comments?: string) => ({
  outputData: mapVerdict({
    activityType: 'integration_review',
    phaseId: null,
    outcome,
    ...(comments !== undefined && { comments }),
  }).outputData,
  byPerson: true as const,
});
const APPROVED = told(byPerson('approved'));
// No integration_review step, or one that gave nothing to land on.
const NOT_APPROVED = { integration: { kind: 'none' } } as const;
// What a person's approval projects onto the integration_review RECORD — which the closer no
// longer reads (the race cases below).
const APPROVED_RECORD = {
  integration_review: {
    shape: 'human_verdict',
    outcome: 'approved',
    comments: 'preview looks right',
    ticketId: 'ticket-1',
    resolvedAt: '2026-01-01T00:00:00Z',
    resolvedByUserId: 'user-1',
  },
} as const;

// The CR's branch holds a commit; develop moves on origin with a conflicting one.
async function conflictingClose(): Promise<{ crId: string; head: string; tip: string }> {
  const crId = await seedCrWithWorktree();
  const cr = await getChangeRequestService().findById(crId);
  if (cr?.worktreePath == null) throw new Error('no worktree');
  const git = getGitService() as FakeGitService;
  await git.writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 1;\n');
  const { sha: head } = await git.commitAll(cr.worktreePath, 'the CR’s picker');
  if (head === null) throw new Error('nothing committed');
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
        `<<<<<<< ${head}\nexport const picker = 1;\n||||||| 1234567\n` +
        `export const picker = 0;\n=======\nexport const picker = 2;\n>>>>>>> ${tip}\n`,
    },
  ];
  return { crId, head, tip };
}

describe('SystemAgent — cr_closer (close-cr handler)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it.each([
    true,
    false,
  ])('carries this CR’s frozen git limits, integration approved: %s', async (approved) => {
    const crId = await seedCrWithWorktree();
    await getFrozenSettings().record(crId, {
      [GIT_PUSH_MAX_RETRIES.key]: 6,
      [GITHUB_MERGE_ATTEMPTS.key]: 7,
    });
    const integrator = new FakeChangeIntegrator();
    const deleted = vi.spyOn(getGitService(), 'deleteRemoteBranch');
    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: approved ? { ...APPROVED } : { ...NOT_APPROVED },
      }),
    );
    expect(result.status).toBe('success');
    const git = getGitService() as FakeGitService;
    if (approved) {
      // The closer pushes nothing of its own before landing (no record commit,
      // _plans/cr-lands-as-one-commit.md D5): the integrator carries the limits, and the landed
      // branch's removal from origin retries under them.
      expect(integrator.calls[0]?.limits).toMatchObject({
        push: { maxRetries: 6 },
        mergeAttempts: 7,
      });
      expect(deleted).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ retry: expect.objectContaining({ maxRetries: 6 }) }),
      );
    } else {
      expect(git.pushCalls.at(-1)?.options.retry).toMatchObject({ maxRetries: 6 });
      expect(integrator.calls).toHaveLength(0);
    }
  });

  it('merged PR → persists prUrl and leaves the worktree for the workflow to remove', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({
      merged: true,
      prUrl: 'https://github.com/o/r/pull/7',
      mergeSha: 'abc',
    });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['merged']).toBe(true);
    const cr = await getChangeRequestService().findById(crId);
    expect(rec(result.outputData)['prUrl']).toBe('https://github.com/o/r/pull/7');
    expect(cr?.prUrl).toBeNull();
    // Git-derived done-ness: the executor still has to commit THIS step's
    // deliverable into the worktree after the handler returns, so the handler
    // must not remove it — the CR workflow does, once the step is delivered.
    expect(harness.store.worktrees.has(worktreeKey(TEST_IDS.repositoryId, crId))).toBe(true);
  });

  it('integration throws (conflict) → failed, worktree left for inspection', async () => {
    const crId = await seedCrWithWorktree();
    const throwing: IChangeIntegrator = {
      integrate: (_p: IntegrateParams) => Promise.reject(new Error('merge conflict')),
    };
    const resolver = new FakeIntegratorResolver(throwing);

    const result = await closerAgent(resolver).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('cr_closer integration failed: merge conflict');
    // P8-D7 — worktree NOT removed by the closer when integration fails. Kept for the
    // failed-CR grace period only: the worker's leftover reaper removes it once the failure is
    // older than `workflow.leftoverReaperFailedGraceDays` (core/cleanup/eligibility.ts), unless
    // it still holds uncommitted or unpushed work.
    expect(harness.store.worktrees.has(worktreeKey(TEST_IDS.repositoryId, crId))).toBe(true);
  });

  // preview-deploy plan, Phase 2 — the decline path: a person's reject, as the workflow
  // settles it (`mapVerdict`) and tells the closer.
  it('a person declines (told declined) → pushes, does not integrate', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const integrator = new FakeChangeIntegrator();
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: told(byPerson('rejected', 'the preview crashes on load')),
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(rec(result.outputData)['merged']).toBe(false);
    expect(rec(result.outputData)['prUrl']).toBeNull();
    expect(integrator.calls).toHaveLength(0);
    expect(
      harness.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${cr?.featureBranchName}`),
    ).toBe(true);
  });

  // The decline path through the real pieces in between (formerly integration-review-human.e2e,
  // "the real reconciler projection into the real closer"), now the workflow's: the person's
  // reject as `mapVerdict` settles it, the decision `integrationDecisionOf` keeps from it, the
  // closer told that. The reconciler still projects the verdict onto the record, for pages and
  // tools — and the closer's directives no longer name integration_review, so nothing it reads
  // comes from there.
  it('a person declines: the decision the workflow keeps, told to the closer, declines the merge', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const recordId = '00000000-0000-4000-8000-0000000a1001';
    const now = new Date('2026-01-01T00:00:00Z');
    harness.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: crId,
      phaseId: null,
      activityType: 'integration_review',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: { shape: 'waiting', ticketId: 'ticket-1' },
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await recordVerdictOnActivity({
      activityRecordId: recordId,
      ticketId: 'ticket-1',
      activityType: 'integration_review',
      outcome: 'rejected',
      comments: 'the preview crashes on load',
      resolvedAt: now,
      resolvedByUserId: 'user-1',
    });

    const priorOutputs: Record<string, Record<string, unknown>> = {};
    // The closer's directives as its activity row stores them (the seed writes the definition's).
    for (const directive of contextRequirementsSchema.parse(
      activityTypeDefinition('cr_closer')?.contextRequirements ?? [],
    )) {
      if (directive.kind !== 'prior_output') continue;
      // The closer reviews at no gate: every directive of its names its activity type.
      for (const named of namedPriorOutputDirectives(directive, null))
        await collectPriorOutput(priorOutputs, named, 'cr_closer', crId);
    }
    // The projected record is there, and the closer is handed none of it.
    expect(harness.store.activityRecords.get(recordId)?.outputData).toMatchObject({
      shape: 'human_verdict',
      outcome: 'rejected',
    });
    expect(priorOutputs).not.toHaveProperty('integration_review');

    const integrator = new FakeChangeIntegrator();
    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        priorOutputs,
        stepParameters: told(byPerson('rejected', 'the preview crashes on load')),
      }),
    );

    expect(result.status).toBe('success');
    // Declined, not merely "no approval": the person's reason is the note.
    expect(rec(result.outputData)['summary']).toBe('integration declined');
    expect(rec(result.outputData)['note']).toBe('the preview crashes on load');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(rec(result.outputData)['merged']).toBe(false);
    expect(rec(result.outputData)['prUrl']).toBeNull();
    expect(integrator.calls).toHaveLength(0);
    expect(
      harness.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${cr?.featureBranchName}`),
    ).toBe(true);
  });

  it('a headless reviewer declines (review_decision, decision rejected) → same', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator();
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: told({
          outputData: {
            shape: 'review_decision',
            decision: 'rejected',
            comments: 'not ready',
            issues: [],
          },
        }),
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(rec(result.outputData)['note']).toBe('not ready');
    expect(integrator.calls).toHaveLength(0);
  });

  // The opt-in rule, and the exact hole CR-8 fell through: a step that never
  // ran is not an approval. The workflow tells `none` then (no integration_review entry).
  it('no integration_review result (told none) → does NOT integrate, pushes the branch', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: { ...NOT_APPROVED },
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(rec(result.outputData)['summary']).toBe('integration not approved');
    expect(rec(result.outputData)['note']).toBe(
      'no integration approval — the merge gate is opt-in',
    );
    expect(integrator.calls).toHaveLength(0);
    expect(
      harness.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${cr?.featureBranchName}`),
    ).toBe(true);
  });

  // CR-8 verbatim: Qwen wrote "approved" at integration_review and the closer
  // merged. A model's word is not the person's click.
  it('a headless reviewer approves (review_decision, told none) → does NOT integrate', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: told({
          outputData: {
            shape: 'review_decision',
            decision: 'approved',
            comments: 'looks good to me',
            issues: [],
          },
        }),
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(integrator.calls).toHaveLength(0);
  });

  it('a person approves (told approved) → integrates', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(true);
    expect(integrator.calls).toHaveLength(1);
  });

  // Prod nexus-pipeline CR-5, both ways round: the closer lands on what it is told, whatever the
  // integration_review record says. The record is a read model the reconciler projects after the
  // signal; the closer started 70 ms before the approval reached it.
  it('the record says approved but the workflow told none → does NOT integrate', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        priorOutputs: { ...APPROVED_RECORD },
        stepParameters: { ...NOT_APPROVED },
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(false);
    expect(integrator.calls).toHaveLength(0);
  });

  it('told approved with no record projected yet → lands', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        priorOutputs: {},
        stepParameters: { ...APPROVED },
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)).toMatchObject({ integrated: true, merged: true });
    expect(integrator.calls).toHaveLength(1);
  });

  // A closer the workflow told nothing fails the step, so the CR parks with why — it never ends
  // "completed, nothing landed". It pushes nothing and lands nothing.
  it.each([
    ['no integration parameter', {}],
    ['an unreadable one', { integration: { kind: 'maybe' } }],
    ['a declined one without its comments key', { integration: { kind: 'declined' } }],
  ])('%s → failed, the branch not merged', async (_label, stepParameters) => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        priorOutputs: { ...APPROVED_RECORD },
        stepParameters,
      }),
    );

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('cr_closer: the workflow gave no integration decision');
    expect(integrator.calls).toHaveLength(0);
    expect(
      harness.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${cr?.featureBranchName}`),
    ).toBe(false);
  });

  // cr-test-must-not-merge Phase 1 — the CR row says whether the closer may
  // merge. The closer forwards it verbatim; it never decides on its own.
  it('autoMerge: false → integrator is told merge: false; integrated, not merged', async () => {
    const crId = await seedCrWithWorktree(false);
    const integrator = new FakeChangeIntegrator({
      merged: false,
      prUrl: 'https://github.com/o/r/pull/8',
      mergeSha: null,
      note: 'PR left open: merge not requested',
    });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(result.status).toBe('success');
    expect(integrator.calls).toHaveLength(1);
    expect(integrator.calls[0]?.merge).toBe(false);
    expect(rec(result.outputData)['integrated']).toBe(true);
    expect(rec(result.outputData)['merged']).toBe(false);
    expect(rec(result.outputData)['note']).toBe('PR left open: merge not requested');
    const cr = await getChangeRequestService().findById(crId);
    expect(cr?.autoMerge).toBe(false);
    expect(rec(result.outputData)['prUrl']).toBe('https://github.com/o/r/pull/8');
    expect(cr?.prUrl).toBeNull();
  });

  it('autoMerge omitted (column default true) → integrator is told merge: true', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
    const resolver = new FakeIntegratorResolver(integrator);

    await closerAgent(resolver).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(integrator.calls).toHaveLength(1);
    expect(integrator.calls[0]?.merge).toBe(true);
    const cr = await getChangeRequestService().findById(crId);
    expect(cr?.autoMerge).toBe(true);
  });

  // _plans/cr-lands-as-one-commit.md D5: the closer's record-before-merge commit is gone — the
  // squash lands the code alone, and the record is in Rogo's store.
  it('a close that merges commits no record first: the merge carries no CR folder file', async () => {
    const crId = await seedCrWithWorktree();
    const context = ctx({
      activityType: 'cr_closer',
      changeRequestId: crId,
      stepParameters: { ...APPROVED },
    });
    const record = stepFileRel(42, 'title', 'step-1/cycle-1', RESULT_MD);
    const atMerge: (string | null)[] = [];
    const integrator: IChangeIntegrator = {
      integrate: async (_p: IntegrateParams) => {
        atMerge.push(await getGitService().readCommittedFile(context.worktreePath, record));
        return { merged: true, prUrl: 'https://x/pr/2', mergeSha: 'm2' };
      },
    };

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(context);

    expect(result.status).toBe('success');
    expect(atMerge).toEqual([null]);
    expect(rec(result.outputData)).not.toHaveProperty('recordSha');
    const tree = harness.store.worktrees.get(worktreeKey(context.repositoryId, crId));
    expect(
      [...(tree?.committedPaths ?? [])].filter((p) => p.startsWith('_rogo/change-requests/')),
    ).toEqual([]);
  });

  it('a close that does not merge commits no record before integrating', async () => {
    const crId = await seedCrWithWorktree(false);
    const context = ctx({
      activityType: 'cr_closer',
      changeRequestId: crId,
      stepParameters: { ...APPROVED },
    });
    const record = stepFileRel(42, 'title', 'step-1/cycle-1', RESULT_MD);
    const atIntegrate: (string | null)[] = [];
    const integrator: IChangeIntegrator = {
      integrate: async (_p: IntegrateParams) => {
        atIntegrate.push(await getGitService().readCommittedFile(context.worktreePath, record));
        return { merged: false, prUrl: 'https://x/pr/3', mergeSha: null };
      },
    };

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(context);

    expect(atIntegrate).toEqual([null]);
    expect(rec(result.outputData)).not.toHaveProperty('recordSha');
  });

  it('the Null pipeline (auto_approved) → today’s path, integrates', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
    const resolver = new FakeIntegratorResolver(integrator);

    const result = await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: told({
          outputData: { shape: 'auto_approved', summary: 'inactive', reason: 'inactive' },
        }),
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['integrated']).toBe(true);
    expect(integrator.calls).toHaveLength(1);
  });

  // pipeline-efficiency #13 — the assumptions Rogo adopted for the requester
  // are listed on the pull request, where they look before the change lands.
  it('lists the assumptions Rogo adopted in the pull request body', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: false, prUrl: 'https://x/pr/2' });
    const resolver = new FakeIntegratorResolver(integrator);

    await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: { ...APPROVED },
        priorOutputs: {
          design_triage: {
            depth: 'full',
            adoptedAssumptions: [
              {
                questionId: 'fr2',
                question: 'What shape should the API accept for paidAt?',
                assumption: 'Both a date and a timestamp, stored as an ISO string.',
                raisedBy: 'design_triage',
              },
            ],
          },
        },
      }),
    );

    const body = integrator.calls[0]?.body ?? '';
    expect(body).toContain('## Assumptions Rogo adopted');
    expect(body).toContain(
      '- `fr2` What shape should the API accept for paidAt?\n  - adopted: Both a date and a timestamp, stored as an ISO string.',
    );
  });

  it('leaves the pull request body alone when nothing was adopted', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: false, prUrl: 'https://x/pr/3' });
    const resolver = new FakeIntegratorResolver(integrator);

    await closerAgent(resolver).execute(
      ctx({
        activityType: 'cr_closer',
        changeRequestId: crId,
        stepParameters: { ...APPROVED },
        priorOutputs: { design_triage: { depth: 'minimal', adoptedAssumptions: [] } },
      }),
    );

    expect(integrator.calls[0]?.body).not.toContain('Assumptions Rogo adopted');
  });

  // The close as it is before a merge check exists (_plans/merge-conflict-with-main.md 0.4):
  // what an approved close hands the integrator, and that a repository which never merges
  // directly (an ssh-alias repo such as NCR) is still integrated — told not to merge.
  it('an approved close hands the integrator the CR’s branch, its target and the merge flag', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

    await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(integrator.calls).toHaveLength(1);
    expect(integrator.calls[0]).toMatchObject({
      repoId: TEST_IDS.repositoryId,
      featureBranch: cr?.featureBranchName,
      targetBranch: cr?.targetBranch,
      title: `[CR-${String(cr?.crNumber)}] close me`,
      merge: true,
    });
  });

  it('an approved close on a repository that never merges directly → integrated, told merge: false', async () => {
    const crId = await seedCrWithWorktree();
    await getRepositoryService().update(TEST_IDS.repositoryId, { allowDirectMerge: false });
    const integrator = new FakeChangeIntegrator({ merged: false, prUrl: null, mergeSha: null });

    const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
      ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
    );

    expect(result.status).toBe('success');
    expect(integrator.calls).toHaveLength(1);
    expect(integrator.calls[0]?.merge).toBe(false);
    expect(rec(result.outputData)['integrated']).toBe(true);
    expect(rec(result.outputData)['merged']).toBe(false);
  });

  // The merge check before integrating (_plans/merge-conflict-with-main.md 1.7, Decision 2, Open
  // decision B): an approved close trial-merges the target first; an unapproved one pushes as
  // before.
  describe('the merge check before integrating', () => {
    it('an approved close on a conflicting target fails with the reason and stores it, integrating nothing', async () => {
      const { crId, head, tip } = await conflictingClose();
      const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
      );

      expect(result.status).toBe('failed');
      expect(result.errorMessage).toBe('Merge conflict with develop in src/picker.ts');
      expect(integrator.calls).toHaveLength(0);
      expect(await getBaseConflicts().current(crId)).toMatchObject({
        source: 'check',
        activityType: 'cr_closer',
        targetSha: tip,
        oursSha: head,
        recordIds: ['rec-1'],
        proposalState: 'queued',
      });
    });

    // As the session cap's reason is pinned (session-capped-reason.spec.ts): the Dashboard's
    // rule matches this on BASE_CONFLICT_REASON (merge-conflict-with-main 3.4); the gate's half
    // is test/unit/change-requests/base-conflict-reason.spec.ts.
    it('its reason holds BASE_CONFLICT_REASON, and the Dashboard calls the park a merge conflict', async () => {
      const { crId } = await conflictingClose();
      const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });
      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
      );
      expect(result.errorMessage).toContain(BASE_CONFLICT_REASON);

      const cr = crFacts({ status: 'blocked' });
      cr.parks = [
        eventRow(cr.id, 'cr.blocked', at(26), {
          stepIndex: 11,
          activityType: 'cr_closer',
          blockKind: 'error',
          reason: result.errorMessage,
        }),
      ];
      const { projection, view } = materializeCrFixture({
        crId: cr.id,
        status: 'blocked',
        definition: cr.definition,
        events: cr.parks,
      });
      cr.projection = projection;
      const outcome = decide({
        cr,
        now: at(30),
        step: currentStep(cr, new Map()),
        park: view.park,
        health: null,
        holdingCheck: null,
        names: new Map(),
        thresholds: { quietAfterMs: 600_000, notPickedUpAfterMs: 120_000, waitOverdueMs: 1e9 },
      });
      expect(outcome.attention).toMatchObject({
        kind: 'base_conflict',
        reason: result.errorMessage,
      });
    });

    it('an approved close on a repository that only pushes the branch checks too', async () => {
      const { crId } = await conflictingClose();
      await getRepositoryService().update(TEST_IDS.repositoryId, { allowDirectMerge: false });
      const integrator = new FakeChangeIntegrator({ merged: false, prUrl: null, mergeSha: null });

      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
      );

      expect(result.status).toBe('failed');
      expect(integrator.calls).toHaveLength(0);
    });

    it('an approved close whose check cannot be made fails with why, storing nothing', async () => {
      const { crId } = await conflictingClose();
      (getGitService() as FakeGitService).fetchFails = new Error('Could not resolve host');
      const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
      );

      expect(result.status).toBe('failed');
      expect(result.errorMessage).toBe(
        'Could not check whether develop merges into this change request: the fetch of origin failed (Could not resolve host)',
      );
      expect(integrator.calls).toHaveLength(0);
      expect(await getBaseConflicts().current(crId)).toBeNull();
    });

    it('an unapproved close pushes the branch as before, unchecked', async () => {
      const { crId } = await conflictingClose();
      const cr = await getChangeRequestService().findById(crId);
      const integrator = new FakeChangeIntegrator();

      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({
          activityType: 'cr_closer',
          changeRequestId: crId,
          stepParameters: { ...NOT_APPROVED },
        }),
      );

      expect(result.status).toBe('success');
      expect(rec(result.outputData)['integrated']).toBe(false);
      expect(
        harness.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${cr?.featureBranchName}`),
      ).toBe(true);
      expect(await getBaseConflicts().current(crId)).toBeNull();
    });

    // merge-conflict-with-main 4.6, at the close (formerly base-conflict.e2e): the closer refused
    // on its conflict, the merge written from the decisions (the target taken into the branch,
    // two parents), the closer runs again — the target is in the branch now, so it lands.
    it('refused on its conflict, then run again after the merge is written: integrated', async () => {
      const { crId, head, tip } = await conflictingClose();
      const git = getGitService() as FakeGitService;
      const integrator = new FakeChangeIntegrator({
        merged: true,
        prUrl: 'https://x/pr/1',
        mergeSha: 'm-landed',
      });
      const close = () =>
        closerAgent(new FakeIntegratorResolver(integrator)).execute(
          ctx({
            activityType: 'cr_closer',
            changeRequestId: crId,
            stepParameters: { ...APPROVED },
          }),
        );

      const refused = await close();
      expect(refused.status).toBe('failed');
      expect(integrator.calls).toHaveLength(0);
      expect(await getBaseConflicts().current(crId)).toMatchObject({
        activityType: 'cr_closer',
        targetSha: tip,
        oursSha: head,
      });

      const written = await git.commitMergeResolution(
        TEST_IDS.repositoryId,
        crId,
        tip,
        [{ path: 'src/picker.ts', content: 'export const picker = 3;\n' }],
        'rogo: merge develop into CR — 1 conflict decided by ada',
      );
      expect(written).toMatchObject({ merged: true });

      const landed = await close();
      expect(landed.status).toBe('success');
      expect(rec(landed.outputData)).toMatchObject({
        integrated: true,
        merged: true,
        mergeSha: 'm-landed',
        prUrl: 'https://x/pr/1',
      });
      expect(integrator.calls).toHaveLength(1);
      // Nothing left open: the check found the target in the branch.
      expect(await getBaseConflicts().current(crId)).toBeNull();
    });

    it('an approved close on a target that merges cleanly integrates', async () => {
      const { crId } = await conflictingClose();
      (getGitService() as FakeGitService).conflicted = [];
      const integrator = new FakeChangeIntegrator({ merged: true, prUrl: 'https://x/pr/1' });

      const result = await closerAgent(new FakeIntegratorResolver(integrator)).execute(
        ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
      );

      expect(result.status).toBe('success');
      expect(integrator.calls).toHaveLength(1);
    });
  });
});

// An approved close of `crId` through `integrator`.
function close(crId: string, integrator: IChangeIntegrator): ReturnType<SystemAgent['execute']> {
  return closerAgent(new FakeIntegratorResolver(integrator)).execute(
    ctx({ activityType: 'cr_closer', changeRequestId: crId, stepParameters: { ...APPROVED } }),
  );
}

// A change request lands as one commit (_plans/cr-lands-as-one-commit.md 2.3, 2.6): the closer
// hands the integrator what the landing message needs — the CR's number and title, one line per
// phase that committed — and, once the change has landed, deletes the CR branch on origin. A
// deletion that fails is a warn line, never a failed close.
describe('SystemAgent — cr_closer lands one commit and removes the branch', () => {
  type Line = Record<string, unknown>;
  const base = getLogger() as unknown as Record<symbol, unknown>;
  const logger = getLogger();
  let original: unknown;
  let level: string;
  let lines: Line[];
  beforeEach(() => {
    buildTestApp();
    lines = [];
    level = logger.level;
    logger.level = 'debug';
    original = base[pino.symbols.streamSym];
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as Line);
      },
    };
  });
  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    logger.level = level;
    resetAllPorts();
  });

  it('hands the integrator the CR’s number, title and one line per phase that committed', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const phases = getPhaseService();
    const second = await phases.create({ changeRequestId: crId, phaseNumber: 2, phaseName: 'API' });
    await phases.create({ changeRequestId: crId, phaseNumber: 3, phaseName: 'Nothing changed' });
    const first = await phases.create({
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'Storage',
    });
    await phases.recordCommit(first.id, 'a'.repeat(40), 'phase 1');
    await phases.recordCommit(second.id, 'b'.repeat(40), 'phase 2');
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: null });

    await close(crId, integrator);

    expect(integrator.calls[0]).toMatchObject({
      title: `[CR-${String(cr?.crNumber)}] close me`,
      crNumber: cr?.crNumber,
      crTitle: 'close me',
      phaseSummaries: ['Phase 1: Storage', 'Phase 2: API'],
    });
  });

  it('no phases → no summaries', async () => {
    const crId = await seedCrWithWorktree();
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: null });

    await close(crId, integrator);

    expect(integrator.calls[0]?.phaseSummaries).toEqual([]);
  });

  it('merged → the CR branch is deleted on origin, with the CR’s push limits', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: null, mergeSha: 'm1' });

    const result = await close(crId, integrator);

    expect(result.status).toBe('success');
    const git = getGitService() as FakeGitService;
    expect(git.deletedRemoteBranches).toEqual([
      { repoId: TEST_IDS.repositoryId, branch: cr?.featureBranchName },
    ]);
    expect(lines.find((line) => line['msg'] === 'cr_closer.branch_deleted')).toMatchObject({
      level: 'info',
      featureBranch: cr?.featureBranchName,
    });
  });

  it('not merged (a PR left open, or merge not requested) → the branch stays on origin', async () => {
    const crId = await seedCrWithWorktree(false);
    const integrator = new FakeChangeIntegrator({
      merged: false,
      prUrl: 'https://x/pr/4',
      mergeSha: null,
      note: 'PR left open: merge not requested',
    });

    const result = await close(crId, integrator);

    expect(result.status).toBe('success');
    expect((getGitService() as FakeGitService).deletedRemoteBranches).toEqual([]);
  });

  it('a deletion that fails warns and the close still succeeds, merged', async () => {
    const crId = await seedCrWithWorktree();
    const cr = await getChangeRequestService().findById(crId);
    const git = getGitService() as FakeGitService;
    git.deleteRemoteFailures.push(new Error('remote hung up'));
    const integrator = new FakeChangeIntegrator({ merged: true, prUrl: null, mergeSha: 'm2' });

    const result = await close(crId, integrator);

    expect(result.status).toBe('success');
    expect(rec(result.outputData)).toMatchObject({ merged: true, mergeSha: 'm2' });
    expect(git.deletedRemoteBranches).toEqual([]);
    const warn = lines.find((line) => line['msg'] === 'cr_closer.branch_delete_failed');
    expect(warn).toMatchObject({ level: 'warn', featureBranch: cr?.featureBranchName });
    expect((warn?.['err'] as Line | undefined)?.['message']).toBe('remote hung up');
    expect(lines.find((line) => line['msg'] === 'cr_closer.branch_deleted')).toBeUndefined();
  });
});
