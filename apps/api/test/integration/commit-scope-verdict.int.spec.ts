// The commit activity records a scope verdict and commits anyway (code-map
// plan, Phase 7.2). The point of the test is the "anyway": if this ever fails
// a commit over an out-of-area change, the feature has become the gate it was
// designed not to be.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { nullReleasePlanPayload } from '../../src/change-requests/core/activities/release-plan/null-payload.js';
import { WORK_COMPLETION } from '../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  writeDoerDelivery,
} from '../../src/change-requests/core/doer-reviewer/delivery.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { commitHandler } from '../../src/change-requests/infrastructure/agents/system/commit.js';
import type { IGitService } from '../../src/shared/core/ports/GitService.port.js';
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

function diffFor(paths: string[]): string {
  return paths
    .map((p) => `diff --git a/${p} b/${p}\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,1 @@\n+x`)
    .join('\n');
}

// Only what the commit handler actually calls. A fuller fake would hide which
// of those calls the verdict depends on.
function gitStub(diff: string): IGitService {
  return {
    commitAll: () => Promise.resolve({ committed: true, sha: 'abc1234' }),
    pushBranch: () => Promise.resolve(),
    diff: () => Promise.resolve(diff),
  } as unknown as IGitService;
}

describe('phase_committer — the scope verdict', () => {
  let worktree: string;
  let harness: TestHarness;

  beforeEach(async () => {
    harness = buildTestApp();
    worktree = await mkdtemp(path.join(tmpdir(), 'commit-scope-'));
    // A repo whose map claims `apps/api/` for `engine` and nothing else: the
    // root policy names no area, so everything outside it is unclaimed.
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

  async function context(
    areas: AgentContext['areas'],
    changed: string[],
  ): Promise<{ ctx: AgentContext; git: IGitService }> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Scope test', requirements: 'x' },
      'tester',
    );
    const phase = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'the phase',
      description: 'the phase',
    });
    return {
      git: gitStub(diffFor(changed)),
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
        crDocsDir: path.join(worktree, '_rogo/change-requests/CR-1-scope-test'),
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
        areas,
        agentConfig: CONFIG,
      },
    };
  }

  it('records the verdict and still commits when the change left its area', async () => {
    const { ctx, git } = await context({ primary: 'engine', touched: [] }, [
      'apps/api/src/run.ts',
      'docs/guide.md',
    ]);

    const result = await commitHandler(ctx, git);

    // The commit is the point: it succeeded.
    expect(result.status).toBe('success');
    const output = (result.outputData ?? {}) as Record<string, unknown>;
    expect(output['committed']).toBe(true);
    expect(output['sha']).toBe('abc1234');
    // …and the fact was recorded alongside it.
    expect(output['scopeVerdict']).toMatchObject({
      kind: 'checked',
      inScope: 1,
      outOfScope: 1,
      unexpectedAreas: ['unclaimed'],
    });
  });

  it('records a clean verdict when the change stayed put', async () => {
    const { ctx, git } = await context({ primary: 'engine', touched: [] }, [
      'apps/api/src/run.ts',
      'apps/api/src/util.ts',
    ]);

    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('success');
    expect((result.outputData as Record<string, unknown>)['scopeVerdict']).toMatchObject({
      kind: 'checked',
      outOfScope: 0,
    });
  });

  // Plan 7.4 — not a pass, not a failure, and never a fallback to the
  // requester's guess.
  // architect-grooms-the-code-map Phase 4: the intake classified this CR
  // before the design added `billing` to the map, and approval wrote the
  // policy file to the branch. Code landing there is expected, not a breach.
  it('counts an area the approved design added as expected ground', async () => {
    await mkdir(path.join(worktree, 'apps/api/src/billing/_rogo'), { recursive: true });
    await writeFile(
      path.join(worktree, 'apps/api/src/billing/_rogo', 'policy.yaml'),
      'functionalArea: billing\nname: Billing\npurpose: Invoices.\n',
      'utf8',
    );
    const { ctx, git } = await context({ primary: 'engine', touched: [] }, [
      'apps/api/src/run.ts',
      'apps/api/src/billing/invoice.ts',
    ]);
    ctx.priorOutputs = {
      solution_architect: { shape: 'structured', proposedAreas: ['billing'] },
    };

    const result = await commitHandler(ctx, git);

    const verdict = (result.outputData as Record<string, unknown>)['scopeVerdict'] as Record<
      string,
      unknown
    >;
    expect(verdict['kind']).toBe('checked');
    expect(verdict['expectedAreas']).toEqual(['engine', 'billing']);
    expect(verdict['outOfScope']).toBe(0);
    expect(verdict['unexpectedAreas']).toEqual([]);
  });

  it('records unclassified for a CR that never ran intake, and commits', async () => {
    const { ctx, git } = await context(null, ['apps/api/src/run.ts']);

    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('success');
    expect((result.outputData as Record<string, unknown>)['committed']).toBe(true);
    expect((result.outputData as Record<string, unknown>)['scopeVerdict']).toMatchObject({
      kind: 'unclassified',
      changedFiles: 1,
    });
  });

  // ── the CR functional area list (15-functional-domain-gates, 15.9) ──────
  // On a CR the list gates, the commit judges the list against the written map: the phase's
  // findings fail the step (fails closed), the before-PR findings ride on the record for the
  // merge gate. The verdict above is computed as ever.

  // The merge base: the map as the worktree held it before the CR (the `beforeEach` files).
  const BASE: Record<string, string> = {
    '_rogo/policy.yaml': 'crossCutting: false\n',
    'apps/api/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
  };

  function gatedGit(diff: string, mergeBase: string | null = 'base-sha'): IGitService {
    return {
      commitAll: () => Promise.resolve({ committed: true, sha: 'abc1234' }),
      pushBranch: () => Promise.resolve(),
      diff: () => Promise.resolve(diff),
      mergeBase: () => Promise.resolve(mergeBase),
      listFilesAtSha: () => Promise.resolve(Object.keys(BASE)),
      readFileAtSha: (_repo: string, _sha: string, rel: string) =>
        Promise.resolve(new Map(Object.entries(BASE)).get(rel) ?? null),
    } as unknown as IGitService;
  }

  const ENGINE = {
    status: 'existing' as const,
    functionalAreaId: 'engine',
    role: 'primary' as const,
    reason: 'the engine',
  };
  const BILLING = {
    status: 'new' as const,
    functionalAreaId: 'billing',
    role: 'touched' as const,
    reason: 'invoicing',
    name: 'Billing',
    purpose: 'Invoices.',
    parent: 'engine',
    crossCutting: false,
    dir: 'apps/api/src/billing',
  };

  async function gated(
    changed: string[],
    entries: unknown[],
    mergeBase: string | null = 'base-sha',
  ): Promise<{ ctx: AgentContext; git: IGitService }> {
    const made = await context({ primary: 'engine', touched: [] }, changed);
    await harness.functionalAreaLists.revise({
      changeRequestId: made.ctx.changeRequestId,
      revisedBy: 'cr_intake',
      entries: entries as Parameters<typeof harness.functionalAreaLists.revise>[0]['entries'],
    });
    return { ctx: made.ctx, git: gatedGit(diffFor(changed), mergeBase) };
  }

  function check(result: { outputData: unknown }): Record<string, unknown> | undefined {
    return (result.outputData as Record<string, unknown>)['functionalAreaCheck'] as
      | Record<string, unknown>
      | undefined;
  }

  it.each([
    false,
    true,
  ])('modern commit saves the shared scope assessment (missing required area: %s)', async (missing) => {
    const { ctx, git } = await gated(
      ['apps/api/src/run.ts'],
      missing ? [ENGINE, BILLING] : [ENGINE],
    );
    const payload = nullReleasePlanPayload('minimal');
    const phase = payload.phases[0];
    if (phase === undefined) throw new Error('fixture phase missing');
    phase.createsFunctionalAreas = missing ? ['billing'] : [];
    const plan = {
      recordId: 'accepted-plan',
      output: writeDoerDelivery(
        deliveryContract({
          contractId: 'release_plan@1',
          side: 'doer',
          payloadSchema: z.unknown(),
        }),
        { summary: 'Accepted plan', payload },
        { identity: { recordId: 'accepted-plan', levelId: 'planner' } },
      ),
    };
    const report = {
      recordId: 'accepted-developer',
      output: writeDoerDelivery(
        deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
        { summary: 'Delivered phase', payload: { steps: [{ step: 'S1', status: 'done' }] } },
        {
          identity: {
            recordId: 'accepted-developer',
            levelId: 'developer',
            phaseId: ctx.phase?.phaseId ?? null,
          },
          upstream: [{ level: 'planner', recordId: plan.recordId }],
        },
      ),
    };
    const result = await commitHandler(
      {
        ...ctx,
        generation: 0,
        completionPolicy: WORK_COMPLETION,
        completionInput: { level: 'developer', aggregate: false },
        reviewed: { level: 'developer', recordId: report.recordId },
        upstreamRead: {
          levelDoers: new Set(['release_planner', 'developer']),
          deliveries: new Map([
            ['release_planner', plan],
            ['developer', report],
          ]),
          deliveriesById: new Map([
            [plan.recordId, plan],
            [report.recordId, report],
          ]),
        },
      },
      git,
    );
    expect(result.status, result.errorMessage).toBe(missing ? 'failed' : 'success');
    expect(result.outputData).toMatchObject({ committed: true, scopeVerdict: { kind: 'checked' } });
    const part = readDelivery(result.outputData).completion;
    expect(part?.assessments[0]).toMatchObject({
      eligible: !missing,
      transition: 'close_phase',
      binding: { generation: 0, planRevision: plan.recordId },
    });
    expect(part?.sourceAssessments).toEqual([{ source: 'scope', inputDigest: part?.current }]);
    if (missing) expect(result.parkOutcome).toEqual({ kind: 'failure', reason: 'unknown' });
  });

  it('gated: still commits when the change left its area, and records functional_area_off_list', async () => {
    const { ctx, git } = await gated(['apps/api/src/run.ts', 'docs/guide.md'], [ENGINE]);
    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('success');
    expect(check(result)).toMatchObject({
      phase: [],
      beforePr: [
        {
          rule: 'functional_area_off_list',
          items: ['docs/guide.md → unmapped'],
        },
      ],
    });
  });

  it('gated: a new functional area on the list, written in this phase, leaves no finding', async () => {
    await mkdir(path.join(worktree, 'apps/api/src/billing/_rogo'), { recursive: true });
    await writeFile(
      path.join(worktree, 'apps/api/src/billing/_rogo', 'policy.yaml'),
      'functionalArea: billing\nname: Billing\npurpose: Invoices.\nparent: engine\n',
      'utf8',
    );
    const { ctx, git } = await gated(
      [
        'apps/api/src/run.ts',
        'apps/api/src/billing/invoice.ts',
        'apps/api/src/billing/_rogo/policy.yaml',
      ],
      [ENGINE, BILLING],
    );
    await getPlanFileStore().write(
      ctx.worktreePath,
      ctx.crDocsDir,
      planCreating(['billing']),
      ctx.changeRequestId,
    );
    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('success');
    expect(check(result)).toMatchObject({ phase: [], beforePr: [] });
  });

  it('gated: fails the step when the phase did not write what it creates', async () => {
    const { ctx, git } = await gated(['apps/api/src/run.ts'], [ENGINE, BILLING]);
    await getPlanFileStore().write(
      ctx.worktreePath,
      ctx.crDocsDir,
      planCreating(['billing']),
      ctx.changeRequestId,
    );
    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('planned_functional_area_missing');
    // The commit landed all the same, and the record says what it found.
    expect((result.outputData as Record<string, unknown>)['committed']).toBe(true);
    expect(check(result)?.['beforePr']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'new_functional_area_not_created' }),
      ]),
    );
  });

  it('gated: fails closed when the merge base cannot be found', async () => {
    const { ctx, git } = await gated(['apps/api/src/run.ts'], [ENGINE], null);
    const result = await commitHandler(ctx, git);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain(
      'could not be computed (the merge base could not be found)',
    );
  });
});

// A one-phase plan file whose phase creates `ids`.
function planCreating(ids: string[]) {
  return {
    version: 1 as const,
    cr: 'CR-1',
    summary: 'Scope test.',
    status: 'planned' as const,
    phases: [
      {
        id: 'P1',
        title: 'The phase',
        status: 'pending' as const,
        satisfies: ['R1'],
        files: ['apps/api/src/run.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'Do it',
            does: ['Do it.'],
            files: ['apps/api/src/run.ts'],
            doneMeans: ['Done.'],
            after: [],
            status: 'pending' as const,
          },
        ],
        createsFunctionalAreas: ids,
      },
    ],
  };
}
