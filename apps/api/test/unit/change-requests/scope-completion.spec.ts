/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary worktree */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type CompletionBinding, completionPartSchema } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { nullCodeReviewPayload } from '../../../src/change-requests/core/activities/code-review/null-payload.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import {
  completionSourceReceipt,
  readCompletionSourceReceipt,
} from '../../../src/change-requests/core/doer-reviewer/completion-source-receipts.js';
import { WORK_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readDoerDelivery,
  recordCompletion,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  type ScopeCompletionInput,
  scopeCompletion,
} from '../../../src/change-requests/core/doer-reviewer/scope-completion.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { computeFunctionalAreaCheck } from '../../../src/change-requests/core/scope/functional-area-check.js';
import {
  phaseBaseOf,
  prepareScopeCompletion,
  type ScopePreparationInput,
} from '../../../src/change-requests/core/scope/prepare-scope.js';
import { scopeCompletionForReview } from '../../../src/change-requests/core/scope/scope-receipt.js';
import { systemScopeAssessment } from '../../../src/change-requests/core/scope/system-scope-assessment.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import {
  getGitService,
  type IGitService,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const binding: CompletionBinding = completionBindingOf({
  generation: 0,
  conditionSetRevision: 'completion-v1',
  deliveries: [{ level: 'developer', recordId: 'dev-1' }],
  deliveryDigests: [{ recordId: 'dev-1', digest: 'payload' }],
  planRevision: 'plan-1',
  tree: 'tree-1',
  treeExclusion: 'scope-test@1',
});
function facts(over: Partial<ScopeCompletionInput> = {}): ScopeCompletionInput {
  return {
    transition: 'approve_delivery',
    targetAttempt: 'review-1',
    binding,
    level: 'developer',
    recordId: 'dev-1',
    planRevision: 'plan-1',
    plannedPaths: ['README.md'],
    phasePaths: ['README.md'],
    functionalAreas: { kind: 'checked', check: { phase: [], beforePr: [], lintWarnings: [] } },
    areaRevision: 'area-list-1',
    areaEntries: [],
    aggregate: false,
    completesChange: false,
    ...over,
  };
}
const OFF_LIST = {
  rule: 'functional_area_off_list' as const,
  message: 'src/extra.ts is outside the list',
  items: ['src/extra.ts → extra'],
};

const UNUSED = {
  rule: 'functional_area_listed_unused' as const,
  message: 'new-area unused',
  items: ['new-area'],
};

const beforePrOf = (finding: typeof OFF_LIST | typeof UNUSED) => ({
  functionalAreas: {
    kind: 'checked' as const,
    check: { phase: [], beforePr: [finding], lintWarnings: [] },
  },
});

describe('scope source completion policy', () => {
  it('keeps unreported plan deviations visible and advisory without promoting design.trace', () => {
    const result = scopeCompletion(
      facts({ phasePaths: ['README.md', 'src/extra.ts', '_rogo/standards/new.md'] }),
    );
    expect(result).toMatchObject({
      eligible: true,
      unresolved: [],
      advisory: [
        {
          conditionId: 'scope.plan_paths@dev-1',
          evidence: { state: 'failed', reason: expect.stringContaining('_rogo/standards/new.md') },
        },
      ],
    });
    expect(
      result.conditions?.find((condition) => condition.id === 'scope.plan_paths@dev-1'),
    ).toMatchObject({ enforcement: 'advisory', admission: 'advisory' });
  });

  it('keeps phase and before-PR conditions distinct and gives existing code-map findings bounded developer remedies', () => {
    const input = facts({
      functionalAreas: {
        kind: 'checked',
        check: { phase: [], beforePr: [OFF_LIST], lintWarnings: [] },
      },
    });
    expect(scopeCompletion(input).eligible).toBe(true);
    const final = scopeCompletion({ ...input, transition: 'approve_aggregate' });
    expect(final).toMatchObject({
      eligible: false,
      unresolved: [{ owner: { capability: 'scoped_revise' }, permittedWork: ['README.md'] }],
    });
    expect(final.unresolved[0]?.conditionId).toContain('functional_area_off_list');
    expect(final.unresolved[0]?.conditionId).not.toContain('obligation');
    expect(final.unresolved[0]?.permittedWork).not.toContain('src/extra.ts');
  });

  it('does not turn missing scope collection into empty success or require a map on a legacy ungated change', () => {
    expect(
      scopeCompletion(
        facts({
          ownerRecordId: null,
          functionalAreas: { kind: 'failed', reason: 'Git unavailable' },
        }),
      ),
    ).toMatchObject({
      eligible: false,
      unresolved: [
        {
          owner: { recordId: null },
          evidence: { state: 'unavailable', reason: 'Git unavailable' },
        },
      ],
    });
    expect(
      scopeCompletion(
        facts({ functionalAreas: { kind: 'skipped' }, binding: { ...binding, tree: null } }),
      ).eligible,
    ).toBe(true);
    expect(scopeCompletion(facts({ binding: { ...binding, tree: null } }))).toMatchObject({
      eligible: false,
      unresolved: [
        {
          evidence: {
            state: 'unavailable',
            reason: 'The delivered tree identity could not be captured',
          },
        },
      ],
    });
  });

  it('retains a design-owned unused new area as a design-change action', () => {
    const result = scopeCompletion(
      facts({
        transition: 'approve_aggregate',
        aggregate: true,
        areaEntries: [{ functionalAreaId: 'new-area', status: 'new' } as never],
        functionalAreas: {
          kind: 'checked',
          check: {
            phase: [],
            beforePr: [
              {
                rule: 'functional_area_listed_unused',
                message: 'new-area unused',
                items: ['new-area'],
              },
            ],
            lintWarnings: [],
          },
        },
      }),
    );
    expect(result.unresolved[0]).toMatchObject({
      owner: { capability: 'final_fix_design_change' },
      permittedWork: [],
    });
  });

  describe('before-PR findings at the delivery that completes the change', () => {
    const completes = { completesChange: true };

    it('holds a repairable finding at the last phase’s submit, its commit and the fix’s submit', () => {
      for (const transition of ['finish_attempt', 'approve_delivery', 'close_phase'] as const) {
        const result = scopeCompletion(
          facts({ ...beforePrOf(OFF_LIST), ...completes, transition }),
        );
        expect(result).toMatchObject({
          eligible: false,
          unresolved: [
            {
              owner: { capability: 'scoped_revise' },
              permittedWork: ['README.md'],
              evidence: { reason: expect.stringContaining('functional_area_off_list') },
            },
          ],
        });
      }
      const fix = scopeCompletion(
        facts({ ...beforePrOf(OFF_LIST), ...completes, aggregate: true }),
      );
      expect(fix.unresolved[0]?.owner.capability).toBe('scoped_revise');
    });

    it('sends a design-owned unused entry to its owner: the design at a last phase, a design change at a fix', () => {
      const designOwned = {
        ...beforePrOf(UNUSED),
        ...completes,
        areaEntries: [{ functionalAreaId: 'new-area', status: 'new' } as never],
      };
      expect(scopeCompletion(facts(designOwned)).unresolved[0]?.owner.capability).toBe(
        'design_correction',
      );
      expect(
        scopeCompletion(facts({ ...designOwned, aggregate: true })).unresolved[0]?.owner.capability,
      ).toBe('final_fix_design_change');
    });

    it('accepts the same finding at an earlier phase', () => {
      for (const transition of ['finish_attempt', 'approve_delivery', 'close_phase'] as const)
        expect(scopeCompletion(facts({ ...beforePrOf(OFF_LIST), transition })).eligible).toBe(true);
    });
  });
});

function saved(assessment = scopeCompletion(facts())) {
  return recordCompletion(
    { shape: 'system_result', summary: 'scope' },
    {
      assessments: [assessment],
      current: assessment.inputDigest,
      sourceAssessments: [{ source: 'scope', inputDigest: assessment.inputDigest }],
    },
  );
}
describe('explicit per-source assessment receipts', () => {
  it('selects the named receipt independent of current handoff and history order', () => {
    const scope = scopeCompletion(facts());
    const other = scopeCompletion(facts({ planRevision: 'other' }));
    const output = recordCompletion(saved(scope), {
      assessments: [other],
      current: other.inputDigest,
    });
    expect(readDelivery(output).completion?.current).toBe(other.inputDigest);
    expect(completionSourceReceipt(output, 'scope')).toEqual(scope);
    const newer = recordCompletion(output, {
      assessments: [other],
      sourceAssessments: [{ source: 'scope', inputDigest: other.inputDigest }],
    });
    expect(completionSourceReceipt(newer, 'scope')).toEqual(other);
  });
  it('distinguishes historical absence, missing pointers and malformed source identity', () => {
    expect(readCompletionSourceReceipt({}, 'scope')).toEqual({
      outcome: 'absent',
      reason: 'no_completion_part',
    });
    const assessment = scopeCompletion(facts());
    expect(
      readCompletionSourceReceipt(
        { shape: 'system_result', completion: { assessments: [assessment] } },
        'scope',
      ),
    ).toEqual({ outcome: 'absent', reason: 'no_source_pointer' });
    expect(
      completionPartSchema.safeParse({
        assessments: [assessment],
        sourceAssessments: [{ source: 'scope', inputDigest: 'missing' }],
      }).success,
    ).toBe(false);
    expect(
      completionPartSchema.safeParse({
        assessments: [assessment],
        sourceAssessments: [
          { source: 'scope', inputDigest: assessment.inputDigest },
          { source: 'scope', inputDigest: assessment.inputDigest },
        ],
      }).success,
    ).toBe(false);
    expect(
      completionPartSchema.safeParse({
        assessments: [assessment],
        sourceAssessments: [{ source: 'verification', inputDigest: assessment.inputDigest }],
      }).success,
    ).toBe(false);
    expect(
      readCompletionSourceReceipt(
        {
          shape: 'system_result',
          completion: {
            assessments: [assessment],
            sourceAssessments: [{ source: 'scope', inputDigest: 'missing' }],
          },
        },
        'scope',
      ),
    ).toEqual({ outcome: 'unreadable' });
  });
});

describe('scope preparation and exact reviewer consumption', () => {
  let worktree: string;
  let input: ScopePreparationInput;
  let changedFiles: ReturnType<typeof vi.fn<IGitService['changedFiles']>>;
  let diffTrees: ReturnType<typeof vi.fn<IGitService['diffTrees']>>;
  let generation = 0;
  const payload = {
    summary: ['One line'],
    fileChanges: [
      { filePath: 'README.md', operation: 'modify' as const, isTest: false, summary: ['One line'] },
    ],
    steps: [{ step: 'S1', status: 'done' as const }],
  };

  beforeAll(() => {
    registerActivityContracts();
  });

  beforeEach(async () => {
    worktree = await mkdtemp(path.join(tmpdir(), 'scope-completion-'));
    await writeFile(path.join(worktree, 'README.md'), '# One line\n');
    const plan = nullReleasePlanPayload('minimal');
    const first = plan.phases[0];
    if (first === undefined) throw new Error('fixture phase');
    first.files = [{ path: 'src/earlier.ts', status: 'new' }];
    const second = structuredClone(first);
    second.id = 'P2';
    second.files = [{ path: 'README.md', status: 'existing' }];
    const step = second.steps[0];
    if (step === undefined) throw new Error('fixture step');
    step.files = ['README.md'];
    plan.phases.push(second);
    const output = writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Two phases', payload: plan },
      { identity: { recordId: 'plan-1', levelId: 'planner' } },
    );
    const upstream = {
      levelDoers: new Set(['release_planner', 'developer']),
      deliveries: new Map([['release_planner', { recordId: 'plan-1', output }]]),
      deliveriesById: new Map([['plan-1', { recordId: 'plan-1', output }]]),
    };
    input = {
      changeRequestId: 'cr-1',
      worktreePath: worktree,
      crDocsDir: `${worktree}/_rogo/change-requests/CR-1`,
      phaseId: 'phase-2',
      planPhaseId: 'P2',
      activityRecordId: 'dev-1',
      upstream,
      generation: 0,
      completionPolicy: WORK_COMPLETION,
    };
    registerChangeRequestService({
      findById: () =>
        Promise.resolve({
          id: 'cr-1',
          repositoryId: 'repo-1',
          targetBranch: 'main',
          featureBranchName: 'feature',
          baseSha: 'cr-base',
        }),
    } as never);
    registerRepositoryService({ findById: () => Promise.resolve({ settings: {} }) } as never);
    registerDecisionMemory(new FakeDecisionMemory());
    registerFunctionalAreaListStore({
      current: () => Promise.resolve({ revision: generation, entries: [], gated: false }),
    } as never);
    registerPhaseService({
      findByCrId: () =>
        Promise.resolve([
          { id: 'phase-1', phaseNumber: 1, commitSha: 'phase-1-commit' },
          { id: 'phase-2', phaseNumber: 2, commitSha: null },
        ]),
    } as never);
    changedFiles = vi.fn((_repo: string, _cr: string | null, from: string, _to: string | null) =>
      Promise.resolve(
        (from === 'phase-1-commit'
          ? ['README.md', 'src/unreported.ts']
          : ['src/earlier.ts', 'README.md', 'src/unreported.ts']
        ).map((file) => ({ path: file, op: 'M' as const, additions: 1, deletions: 0 })),
      ),
    );
    diffTrees = vi.fn((_root: string, from: string, _to: string) =>
      Promise.resolve(
        (from === 'phase-1-commit'
          ? ['README.md', 'src/unreported.ts']
          : ['src/earlier.ts', 'README.md', 'src/unreported.ts']
        ).map((file) => ({ path: file, status: 'modified' as const })),
      ),
    );
    registerGitService({
      diffTrees,
      originMerges: () => Promise.resolve([]),
      changedFiles,
      listFilesAtSha: () => Promise.resolve(['README.md']),
      readFileAtSha: () => Promise.resolve(null),
      snapshotWorkingTree: () => Promise.resolve('tree-now'),
    } as unknown as IGitService);
    generation = 0;
  });
  afterEach(async () => {
    resetChangeRequestService();
    resetRepositoryService();
    resetFunctionalAreaListStore();
    resetPhaseService();
    resetGitService();
    resetPlanFileStore();
    resetDecisionMemory();
    await rm(worktree, { recursive: true, force: true });
  });

  async function deliveredScope() {
    const prepared = await prepareScopeCompletion(input, payload);
    const output = writeDoerDelivery(
      deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
      {
        summary: 'README changed',
        payload,
      },
      {
        identity: { recordId: 'dev-1', levelId: 'developer', phaseId: 'phase-2' },
        delivered: {
          deliveredTree: prepared.assessment.binding.tree ?? 'unreadable',
          treeExclusion: prepared.assessment.binding.treeExclusion ?? 'unreadable',
        },
        upstream: [{ level: 'planner', recordId: 'plan-1' }],
        completion: {
          assessments: [prepared.assessment],
          current: prepared.assessment.inputDigest,
          sourceAssessments: [{ source: 'scope', inputDigest: prepared.assessment.inputDigest }],
        },
      },
    );
    return { prepared, output };
  }
  function reviewInput(output: Record<string, unknown>) {
    const upstream = input.upstream;
    if (upstream === undefined) throw new Error('fixture input');
    return {
      ...input,
      activityRecordId: 'review-1',
      completionPolicy: { revision: WORK_COMPLETION.revision, sources: ['scope' as const] },
      priorOutputs: {},
      stepParameters: {},
      persister: {} as never,
      upstream: {
        ...upstream,
        deliveries: new Map([...upstream.deliveries, ['developer', { recordId: 'dev-1', output }]]),
        deliveriesById: new Map([
          ...(upstream.deliveriesById ?? []),
          ['dev-1', { recordId: 'dev-1', output }],
        ]),
      },
    };
  }

  it('reads actual phase paths against the preceding commit, not earlier authorized cumulative paths or fileChanges', async () => {
    const { prepared } = await deliveredScope();
    expect(prepared.assessment.eligible).toBe(true);
    const plan = prepared.assessment.advisory.find((action) =>
      action.conditionId.startsWith('scope.plan_paths'),
    );
    expect(plan?.evidence?.reason).toContain('src/unreported.ts');
    expect(plan?.evidence?.reason).not.toContain('src/earlier.ts');
    expect(changedFiles.mock.calls.map((call) => call[2])).toEqual(['cr-base']);
    expect(diffTrees.mock.calls.map((call) => call[1])).toEqual(['phase-1-commit']);
    expect(await phaseBaseOf({ changeRequestId: 'cr-1', phaseId: 'phase-1' }, 'cr-base')).toBe(
      'cr-base',
    );
  });

  it('consumes saved scope facts without executing their code-map rule again, then invalidates changed authority', async () => {
    const { output } = await deliveredScope();
    const built = reviewInput(output);
    changedFiles.mockClear();
    const assessed = await scopeCompletionForReview(built);
    expect(assessed).toMatchObject({ eligible: true, targetAttempt: 'review-1' });
    expect(changedFiles).not.toHaveBeenCalled();
    generation = 1;
    expect(await scopeCompletionForReview(built)).toMatchObject({
      eligible: false,
      unresolved: [
        { conditionId: 'scope.functional_area:phase@dev-1', evidence: { state: 'unavailable' } },
        { conditionId: 'scope.functional_area:beforePr@dev-1', evidence: { state: 'unavailable' } },
      ],
    });
  });

  it('rejects changed same-id ancestor payloads and policy revisions', async () => {
    const { output } = await deliveredScope();
    const built = reviewInput(output);
    expect(
      await scopeCompletionForReview({
        ...built,
        completionPolicy: { ...WORK_COMPLETION, revision: 'next-policy' },
      }),
    ).toMatchObject({ eligible: false });
    const old = built.upstream.deliveries.get('release_planner');
    if (old === undefined) throw new Error('fixture planner');
    const changed = writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Changed plan', payload: { changed: true } },
      { identity: { recordId: 'plan-1', levelId: 'planner' } },
    );
    built.upstream.deliveries.set('release_planner', { ...old, output: changed });
    built.upstream.deliveriesById.set('plan-1', { ...old, output: changed });
    expect(await scopeCompletionForReview(built)).toMatchObject({
      eligible: false,
      unresolved: [
        { conditionId: 'scope.functional_area:phase@dev-1', evidence: { state: 'unavailable' } },
        { conditionId: 'scope.functional_area:beforePr@dev-1', evidence: { state: 'unavailable' } },
      ],
    });
  });

  it('uses the accepted plan to grant blocked-step revise bounds without reading mutable plan progress', async () => {
    const read = vi.fn(() => {
      throw new Error('An accepted input must not read plan progress');
    });
    registerPlanFileStore({ read } as never);
    const revise = {
      baseRecordId: 'dev-before',
      basePhaseId: 'phase-2',
      baseDigest: 'before',
      basePayload: { steps: [{ step: 'S1', status: 'blocked', note: 'Finish the exact line' }] },
      failedList: [],
    };
    const prepared = await developerContract.prepareRevise?.({ ...input, revise });
    expect(prepared?.failedList).toEqual([
      {
        source: 'plan',
        phaseId: 'P2',
        stepId: 'S1',
        deliveryRecordId: 'dev-before',
        reason: 'Finish the exact line',
        files: ['README.md'],
      },
    ]);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])('charges origin merge blobs only when the candidate changed them again: %s', async (changedAgain) => {
    const git = getGitService();
    git.originMerges = () =>
      Promise.resolve([{ sha: 'origin-merge', firstParent: 'before-merge' }]);
    git.diffTreeBlobs = (_root, from) =>
      Promise.resolve([
        {
          path: 'src/from-target.ts',
          before: 'before',
          after: from === 'before-merge' || !changedAgain ? 'merged' : 'candidate',
        },
      ]);
    diffTrees.mockResolvedValue([
      { path: 'README.md', status: 'modified' },
      { path: 'src/from-target.ts', status: 'modified' },
    ]);
    const prepared = await prepareScopeCompletion(input, payload);
    const plan = prepared.assessment.advisory.find((action) =>
      action.conditionId.startsWith('scope.plan_paths'),
    );
    if (changedAgain) expect(plan?.evidence?.reason).toContain('src/from-target.ts');
    else expect(plan).toBeUndefined();
  });

  it('prepares a mandatory phase code-map finding before commit and code review consumes that saved condition', async () => {
    const old = input.upstream?.deliveries.get('release_planner');
    if (old === undefined) throw new Error('fixture planner');
    const plan = nullReleasePlanPayload('minimal');
    const first = plan.phases[0];
    if (first === undefined) throw new Error('fixture phase');
    const second = structuredClone(first);
    second.id = 'P2';
    second.createsFunctionalAreas = ['new-area'];
    plan.phases.push(second);
    const output = writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Create new area in phase two', payload: plan },
      { identity: { recordId: 'plan-1', levelId: 'planner' } },
    );
    if (input.upstream === undefined) throw new Error('fixture upstream');
    input = {
      ...input,
      upstream: {
        ...input.upstream,
        deliveries: new Map([
          ...input.upstream.deliveries,
          ['release_planner', { ...old, output }],
        ]),
        deliveriesById: new Map([
          ...(input.upstream.deliveriesById ?? []),
          ['plan-1', { ...old, output }],
        ]),
      },
    };
    registerFunctionalAreaListStore({
      current: () =>
        Promise.resolve({
          revision: 0,
          gated: true,
          entries: [
            {
              functionalAreaId: 'new-area',
              status: 'new',
              name: 'New area',
              purpose: 'A new area',
              dir: 'src/new',
              reason: 'Accepted design',
              crossCutting: false,
            },
          ],
        }),
    } as never);
    const delivered = await deliveredScope();
    expect(delivered.prepared.assessment).toMatchObject({
      eligible: false,
      unresolved: [
        { conditionId: expect.stringContaining('phase@dev-1:planned_functional_area_missing') },
        { conditionId: expect.stringContaining('beforePr@dev-1:new_functional_area_not_created') },
      ],
    });
    const ruleCalls = changedFiles.mock.calls.length;
    const review = await codeReviewContract.buildGateContext(reviewInput(delivered.output));
    expect(changedFiles).toHaveBeenCalledTimes(ruleCalls);
    expect(codeReviewContract.gate(nullCodeReviewPayload('minimal'), review)).toContain(
      'planned_functional_area_missing',
    );
    expect(review.scopeCompletion?.unresolved[0]?.owner.capability).toBe('scoped_revise');
    expect(readDoerDelivery(delivered.output).completion?.sourceAssessments).toEqual([
      { source: 'scope', inputDigest: delivered.prepared.assessment.inputDigest },
    ]);
    const readMutable = vi.fn(() => {
      throw new Error('Modern commit must not read plan progress');
    });
    registerPlanFileStore({ read: readMutable } as never);
    const context = {
      ...input,
      repositoryId: 'repo-1',
      activityRecordId: 'committer-1',
      phase: { phaseId: 'phase-2', phaseNumber: 2, description: 'Phase two' },
      completionInput: { level: 'developer', aggregate: false },
      reviewed: { level: 'developer', recordId: 'dev-1' },
      upstreamRead: reviewInput(delivered.output).upstream,
    } as unknown as AgentContext;
    const resulting = await computeFunctionalAreaCheck(
      context,
      getGitService(),
      { id: 'cr-1', targetBranch: 'main' },
      'feature',
      '',
    );
    expect(resulting).toMatchObject({
      kind: 'checked',
      check: { phase: [{ rule: 'planned_functional_area_missing' }] },
    });
    expect(await systemScopeAssessment(context, resulting)).toMatchObject({
      eligible: false,
      unresolved: [
        {
          conditionId: expect.stringContaining('phase@committer-1:planned_functional_area_missing'),
          owner: { recordId: 'dev-1', capability: 'scoped_revise' },
          evidence: { state: 'failed' },
        },
        {
          conditionId: expect.stringContaining(
            'beforePr@committer-1:new_functional_area_not_created',
          ),
          owner: { recordId: 'dev-1', capability: 'scoped_revise' },
          evidence: { state: 'failed' },
        },
      ],
    });
    expect(readMutable).not.toHaveBeenCalled();
  });
});
