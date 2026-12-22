import type { CompletionDeclaration, SubmittedStep } from '@rogo/api-schemas';
import { DEVELOPER_DELIVERY } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { aggregateCompletionForReview } from '../../../src/change-requests/core/activities/cr-reviewer/completion.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { phaseDeliveryCompletion } from '../../../src/change-requests/core/activities/phase-completion.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { authorizationForAssessment } from '../../../src/change-requests/core/doer-reviewer/completion-authorizations.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readReviewerVerdict,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import type {
  UpstreamDelivery,
  UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import {
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type {
  IVerificationRunner,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { aggregateStalenessOf } from '../../../src/change-requests/core/review-protocol/aggregate-review.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/contract.js';
import { outputOf } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const TREE = 'whole-change-tree';
const POLICY: CompletionDeclaration = {
  revision: 'completion-v1',
  sources: ['plan', 'requirement'],
};
const PHASES = [
  { id: 'phase-1', phaseNumber: 1 },
  { id: 'phase-2', phaseNumber: 2 },
];
const PLAN = ['apps/api/test/e2e/first.spec.ts', 'apps/api/test/e2e/second.spec.ts'];
const DEFERRED = [
  'apps/api/test/e2e/first-deferred.spec.ts',
  'apps/api/test/e2e/second-deferred.spec.ts',
];
const FIX = 'apps/api/test/e2e/fix.spec.ts';
const noLegacyRead = vi.fn(() => {
  throw new Error('No aggregate source may use recency or plan exports');
});

const planDeclaration = deliveryContract({
  contractId: 'release_plan@1',
  side: 'doer',
  payloadSchema: z.unknown(),
});
const developerDeclaration = deliveryContract({
  contractId: 'developer@1',
  side: 'doer',
  payloadSchema: z.unknown(),
  extension: DEVELOPER_DELIVERY,
});

function plan(recordId = 'plan-1', empty = false): UpstreamDelivery {
  const payload = nullReleasePlanPayload('minimal');
  const first = payload.phases[0];
  if (first?.steps[0] === undefined) throw new Error('fixture phase missing');
  first.files = [
    { path: 'README.md', status: 'existing' },
    { path: PLAN[0] ?? '', status: 'new' },
  ];
  first.steps[0].files = ['README.md', PLAN[0] ?? ''];
  first.steps[0].verifiedBy = { specs: [PLAN[0] ?? ''] };
  const second = structuredClone(first);
  second.id = 'P2';
  if (second.steps[0] === undefined) throw new Error('fixture second step missing');
  second.files = [{ path: PLAN[1] ?? '', status: 'new' }];
  second.steps[0].files = [PLAN[1] ?? ''];
  second.steps[0].verifiedBy = { specs: [PLAN[1] ?? ''] };
  payload.phases.push(second);
  if (empty) payload.phases = [];
  return {
    recordId,
    output: writeDoerDelivery(
      planDeclaration,
      { summary: 'Plan', payload },
      { identity: { recordId, levelId: 'planner' } },
    ),
  };
}

interface Item {
  kind: 'part';
  id: string;
  outcome: 'clear' | 'flagged' | 'not_checked';
  codes?: string[];
}
function proof(findings: unknown[] = [], items: Item[] = []) {
  return {
    checkId: 'code.requirement-specs',
    describe: 'Named requirement specs',
    mode: 'advisory' as const,
    codes: [],
    findings,
    items,
  };
}

function report(
  recordId: string,
  phaseId: string | null,
  options: {
    steps?: SubmittedStep[];
    plannerId?: string;
    checks?: ReturnType<typeof proof>[];
    deferred?: string[];
    tree?: string;
  } = {},
): UpstreamDelivery {
  const steps = options.steps ?? [{ step: 'S1', status: 'done' }];
  return {
    recordId,
    output: writeDoerDelivery(
      developerDeclaration,
      {
        summary: 'Delivered work',
        payload: { summary: ['One line'], fileChanges: [], steps },
        extensions: { deferredSpecs: options.deferred ?? [] },
      },
      {
        identity: { recordId, levelId: 'developer', phaseId },
        upstream: [{ level: 'planner', recordId: options.plannerId ?? 'plan-1' }],
        checks: options.checks ?? [proof()],
        delivered: { deliveredTree: options.tree ?? TREE, treeExclusion: DELIVERY_TREE_EXCLUSION },
      },
    ),
  };
}

function reads(
  phases = [
    report('dev-1', 'phase-1', { deferred: [DEFERRED[0] ?? ''] }),
    report('dev-2', 'phase-2', { deferred: [DEFERRED[1] ?? ''] }),
  ],
  fix: UpstreamDelivery | null = null,
  planners = [plan()],
): UpstreamReads {
  const current = planners.at(-1);
  const sources = [...planners, ...phases, ...(fix === null ? [] : [fix])];
  return {
    levelDoers: new Set(['release_planner', 'developer']),
    deliveries: new Map(current === undefined ? [] : [['release_planner', current]]),
    deliveriesById: new Map(sources.map((source) => [source.recordId, source])),
    aggregate: {
      level: 'developer',
      producer: 'developer',
      phases: phases.map((source, index) => ({
        ...source,
        phaseId: PHASES.at(index)?.id ?? 'missing-phase',
      })),
      fix,
    },
  };
}

function input(upstream = reads(), policy = POLICY): GateContextInput {
  return {
    changeRequestId: 'cr-1',
    activityRecordId: 'review-1',
    phaseId: null,
    planPhaseId: null,
    worktreePath: '/not-on-disk/aggregate',
    crDocsDir: '/not-on-disk/aggregate/_rogo/change-requests/CR-1',
    priorOutputs: {},
    stepParameters: {},
    persister: {} as never,
    generation: 0,
    completionPolicy: policy,
    completionInput: { level: 'developer', aggregate: true },
    upstream,
    treeUnderReview: { tree: TREE, exclusion: DELIVERY_TREE_EXCLUSION },
  };
}

beforeAll(() => {
  registerActivityContracts();
});
beforeEach(() => {
  noLegacyRead.mockClear();
  registerPhaseService({ findByCrId: () => Promise.resolve(PHASES) } as never);
  registerPlanFileStore({ read: noLegacyRead } as never);
  registerPriorOutputReader({
    latestOutput: noLegacyRead,
    latestCrLevelOutput: noLegacyRead,
    latestOutputsPerPhase: noLegacyRead,
  });
  registerRepositoryService({ findById: () => Promise.resolve({ settings: {} }) } as never);
  registerGitService({ snapshotWorkingTree: () => Promise.resolve(TREE) } as never);
  registerKeptChecksStore({ read: () => Promise.resolve(null), keep: () => Promise.resolve() });
});
afterEach(() => {
  resetPhaseService();
  resetPlanFileStore();
  resetPriorOutputReader();
  resetRepositoryService();
  resetGitService();
  resetKeptChecksStore();
  resetChangeRequestService();
  resetCrStore();
  vi.restoreAllMocks();
});

describe('aggregate completion over exact accepted sources', () => {
  it('assesses phase statuses once and uses the resulting fix’s proof without inventing a phase', async () => {
    const rerun = vi.spyOn(requirementSpecsCheck, 'run');
    const fix = report('fix-1', null, {
      steps: [{ step: 'OLD', status: 'blocked', note: 'Not a fix phase' }],
      deferred: [FIX],
    });
    const result = await aggregateCompletionForReview(input(reads(undefined, fix)));
    expect(result.plan).toMatchObject({ eligible: true, transition: 'approve_aggregate' });
    expect(result.plan?.conditions?.map((condition) => condition.id)).toEqual([
      'plan.step:S1@dev-1',
      'plan.step:S1@dev-2',
    ]);
    expect(result.requirement).toMatchObject({
      eligible: true,
      evidence: [{ sourceRecordId: 'fix-1', state: 'not_applicable' }],
    });
    expect(rerun).not.toHaveBeenCalled();
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('retains the accepted blocked phase even when a newer unaccepted report says done', async () => {
    const accepted = report('dev-1', 'phase-1', {
      steps: [{ step: 'S1', status: 'blocked', note: 'Accepted scope needs correction' }],
    });
    const upstream = reads([accepted, report('dev-2', 'phase-2')]);
    const newer = report('unaccepted-dev', 'phase-1');
    const actual = {
      ...upstream,
      deliveriesById: new Map([...(upstream.deliveriesById ?? []), [newer.recordId, newer]]),
    };
    const result = await aggregateCompletionForReview(input(actual));
    expect(result.plan).toMatchObject({
      eligible: false,
      unresolved: [{ conditionId: 'plan.step:S1@dev-1', evidence: { state: 'failed' } }],
    });
  });

  it('requires the exact owed step set and every active phase', async () => {
    const incomplete = await aggregateCompletionForReview(
      input(reads([report('dev-1', 'phase-1'), report('dev-2', 'phase-2', { steps: [] })])),
    );
    expect(incomplete.plan).toMatchObject({
      eligible: false,
      unresolved: [{ reasonId: 'plan.evidence_unavailable' }],
    });
    const omitted = await aggregateCompletionForReview(input(reads([report('dev-1', 'phase-1')])));
    expect(
      omitted.plan?.unresolved.some(
        (action) => action.conditionId === 'plan.aggregate_coverage@review-1',
      ),
    ).toBe(true);
    const proofOnly = await aggregateCompletionForReview(
      input(reads([report('dev-1', 'phase-1')]), {
        revision: POLICY.revision,
        sources: ['requirement'],
      }),
    );
    expect(proofOnly.requirement?.eligible).toBe(false);
  });

  it('keeps each phase’s recorded planner revision when a later plan was accepted', async () => {
    const result = await aggregateCompletionForReview(
      input(
        reads(
          [report('dev-1', 'phase-1'), report('dev-2', 'phase-2', { plannerId: 'plan-2' })],
          null,
          [plan(), plan('plan-2')],
        ),
      ),
    );
    expect(result.plan?.eligible).toBe(true);
    expect(result.plan?.conditions?.map((condition) => condition.source.revision)).toEqual([
      'plan-1',
      'plan-2',
    ]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('does not reroute a historically accepted blocked phase, or turn its old grant into new authority', async () => {
    const accepted = report('dev-1', 'phase-1', {
      steps: [{ step: 'S1', status: 'blocked', note: 'Hardware unavailable' }],
    });
    const upstream = reads([accepted, report('dev-2', 'phase-2')]);
    const original = phaseDeliveryCompletion({
      transition: 'close_phase',
      targetAttempt: 'closer-1',
      upstream,
      delivery: accepted,
      phase: { phaseId: 'phase-1', phaseNumber: 1 },
      generation: 0,
      policyRevision: POLICY.revision,
      level: 'developer',
      contractId: 'developer@1',
    });
    const authorization = authorizationForAssessment({
      id: 'acceptance-1',
      actor: 'ada',
      reason: 'Accept unavailable hardware',
      kind: 'closer_acceptance',
      generation: 0,
      recordId: 'closer-1',
      assessment: original,
    });
    if (authorization === null) throw new Error('fixture acceptance missing');
    const gate = await crReviewContract.buildGateContext({
      ...input(upstream),
      acceptedCompletions: [{ assessment: original, authorization }],
    });
    expect(gate.planCompletion).toMatchObject({
      eligible: true,
      authorizations: [],
      settlements: [
        {
          authorization: { transition: 'close_phase', targetAttempt: 'closer-1' },
          originalEvidence: { state: 'failed' },
        },
      ],
    });
    expect(
      gate.planCompletion?.evidence?.find((fact) => fact.conditionId === 'plan.step:S1@dev-1')
        ?.state,
    ).toBe('not_applicable');
    expect(gate.completionReasons).toEqual([]);
    const changed = report('dev-1', 'phase-1', {
      steps: [{ step: 'S1', status: 'blocked', note: 'Different blocked requirement' }],
    });
    const stale = await crReviewContract.buildGateContext({
      ...input(reads([changed, report('dev-2', 'phase-2')])),
      acceptedCompletions: [{ assessment: original, authorization }],
    });
    expect(stale.planCompletion?.eligible).toBe(false);
  });

  it('distinguishes a legitimate no-phase plan from absent accepted phase work', async () => {
    registerPhaseService({ findByCrId: () => Promise.resolve([]) } as never);
    const empty = await aggregateCompletionForReview(
      input(reads([], null, [plan('empty-plan', true)])),
    );
    expect(empty.plan).toMatchObject({ eligible: true, evidence: [{ state: 'not_applicable' }] });
    expect(empty.requirement?.eligible).toBe(true);
    const absent = await aggregateCompletionForReview(input(reads([])));
    expect(absent.plan?.eligible).toBe(false);
  });
});

describe('aggregate proof and actual review contract', () => {
  it('blocks a missing named spec in the final fix and retains the failed fact without rerunning the producer', async () => {
    const missing = proof(
      [
        {
          rule: 'requirement_spec_missing',
          source: 'planner',
          missing: [{ requirementId: 'R1', path: PLAN[0] }],
        },
      ],
      [{ kind: 'part', id: 'R1', outcome: 'flagged', codes: ['requirement_spec_missing'] }],
    );
    const rerun = vi.spyOn(requirementSpecsCheck, 'run');
    const gateInput = input(reads(undefined, report('fix-1', null, { checks: [missing] })));
    const gate = await crReviewContract.buildGateContext(gateInput);
    expect(gate.requirementCompletion).toMatchObject({
      eligible: false,
      unresolved: [{ owner: { capability: 'scoped_revise' }, permittedWork: [PLAN[0]] }],
    });
    const approve = {
      decision: 'approved' as const,
      comments: ['Ready'],
      issues: [],
      upstreamConformance: [],
    };
    expect(crReviewContract.gate(approve, gate)).toContain(
      'unresolved mandatory completion conditions',
    );
    const reject = {
      ...approve,
      decision: 'rejected' as const,
      comments: ['The prepared proof condition needs correction'],
    };
    expect(crReviewContract.gate(reject, gate)).toBeNull();
    const saved = outputOf(crReviewContract, reject, gate);
    expect(readReviewerVerdict(saved).failedList).toMatchObject([
      {
        source: 'verifier',
        files: [PLAN[0]],
        completion: { action: { conditionId: 'requirement.spec:R1@fix-1' } },
      },
    ]);
    expect(
      readDelivery(saved).completion?.sourceAssessments?.map((pointer) => pointer.source),
    ).toEqual(['plan', 'requirement']);
    expect(rerun).not.toHaveBeenCalled();
  });

  it('keeps absent manifest execution/unnamed proof advisory, and unreadable saved findings mandatory', async () => {
    const advisory = proof(
      [],
      [
        { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
        { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_unnamed'] },
      ],
    );
    const result = await aggregateCompletionForReview(
      input(reads(undefined, report('fix-1', null, { checks: [advisory] }))),
    );
    expect(result.requirement).toMatchObject({ eligible: true });
    expect(result.requirement?.advisory).toHaveLength(2);
    const unread = await aggregateCompletionForReview(
      input(
        reads(undefined, report('fix-1', null, { checks: [proof([{ missing: 'not a list' }])] })),
      ),
    );
    expect(unread.requirement).toMatchObject({
      eligible: false,
      unresolved: [{ evidence: { state: 'unavailable' } }],
    });
  });

  it('does not apply a saved current-tree proof to a different resulting tree', async () => {
    const checked = proof([], [{ kind: 'part', id: 'R1', outcome: 'clear' }]);
    const gateInput = input(reads(undefined, report('fix-1', null, { checks: [checked] })));
    const result = await aggregateCompletionForReview({
      ...gateInput,
      treeUnderReview: {
        tree: 'changed-after-delivery',
        exclusion: DELIVERY_TREE_EXCLUSION,
      },
    });
    expect(result.requirement).toMatchObject({
      eligible: false,
      unresolved: [{ evidence: { state: 'unavailable' } }],
    });
    expect(result.plan?.eligible).toBe(true);
  });

  it('hands the actual managed validator every exact phase/fix manifest at CR scope', async () => {
    const calls: VerifyOptions[] = [];
    registerRepositoryService({
      findById: () =>
        Promise.resolve({
          settings: {
            verification: {
              install: false,
              scripts: { smoke: { command: 'pnpm smoke' } },
              requiredScripts: ['smoke'],
            },
          },
        }),
    } as never);
    const runner: IVerificationRunner = {
      fingerprintInputs: () =>
        Promise.resolve({
          packageManager: 'pnpm',
          quickCommands: [],
          install: false,
          env: 'env',
          declared: '',
          worktree: 'worktree',
        }),
      verify: (_path, options) => {
        if (options !== undefined) calls.push(options);
        return Promise.resolve({
          packageManager: 'pnpm',
          checks: [
            { name: 'smoke', command: 'pnpm smoke', ok: true, exitCode: 0, outputTail: 'passed' },
          ],
        });
      },
    };
    const gate = input(reads(undefined, report('fix-1', null, { steps: [], deferred: [FIX] })));
    const result = await verifyHandler(
      {
        ...gate,
        repositoryId: 'repo-1',
        upstreamRead: gate.upstream,
        phase: null,
        reviewed: undefined,
      } as unknown as AgentContext,
      runner,
      {
        plans: () => ({ read: noLegacyRead }) as never,
        outputs: () => ({ latestOutputsPerPhase: noLegacyRead }) as never,
        phases: () =>
          Promise.resolve(
            PHASES.map((phase) => ({ phaseId: phase.id, phaseNumber: phase.phaseNumber })),
          ),
      },
    );
    expect(result.status, result.errorMessage).toBe('success');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.specManifest).toEqual([...PLAN, ...DEFERRED, FIX]);
    expect(calls[0]?.requiredScripts).toMatchObject([{ name: 'smoke', command: 'pnpm smoke' }]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });
});

describe('the merge gate’s repair scope for a failed check', () => {
  const lockfileRunner: IVerificationRunner = {
    fingerprintInputs: () =>
      Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: ['pnpm install'],
        install: true,
        env: 'env',
        declared: '',
        worktree: 'worktree',
      }),
    verify: () =>
      Promise.resolve({
        packageManager: 'pnpm',
        checks: [
          {
            name: 'install',
            command: 'pnpm install',
            ok: false,
            exitCode: 1,
            outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE',
          },
        ],
      }),
  };
  async function failedListAt(upstream: UpstreamReads) {
    const gate = input(upstream);
    const result = await verifyHandler(
      {
        ...gate,
        repositoryId: 'repo-1',
        upstreamRead: gate.upstream,
        phase: null,
        reviewed: undefined,
        activityType: 'local_verification',
      } as unknown as AgentContext,
      lockfileRunner,
    );
    expect(result.outputData).toMatchObject({ decision: 'rejected' });
    return (result.outputData as { failedList?: unknown[] }).failedList;
  }

  it('with no final fix, a candidate failure goes to the developer inside every accepted phase’s work', async () => {
    expect(await failedListAt(reads())).toMatchObject([
      {
        source: 'verifier',
        files: ['README.md', ...PLAN],
        completion: { action: { owner: { capability: 'repair_here' } } },
      },
    ]);
  });

  it('with a final fix that cannot be read, it has no permitted work and stays a person’s', async () => {
    const list = await failedListAt(reads(undefined, report('fix-1', null, { steps: [] })));
    expect(list).toMatchObject([
      { files: [], completion: { action: { owner: { capability: 'person_correction' } } } },
    ]);
  });
});

describe('a check that fails then passes at the merge gate', () => {
  it('is an eligible approval, reporting the first failure, with nothing sent back', async () => {
    let runs = 0;
    const runner: IVerificationRunner = {
      fingerprintInputs: () =>
        Promise.resolve({
          packageManager: 'npm',
          quickCommands: ['npm run check'],
          install: false,
          env: 'env',
          declared: '',
          worktree: 'worktree',
        }),
      verify: () => {
        const ok = runs++ > 0;
        return Promise.resolve({
          packageManager: 'npm',
          checks: [
            {
              name: 'check',
              command: 'npm run check',
              ok,
              exitCode: ok ? 0 : 1,
              outputTail: ok ? '' : ' FAIL  src/SimulatorScreen.test.tsx > simulator > shows',
            },
          ],
        });
      },
    };
    registerChangeRequestService({
      findById: () => Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1', baseSha: 'base-sha' }),
    } as never);
    registerGitService({
      snapshotWorkingTree: () => Promise.resolve(TREE),
      changedFiles: () => Promise.resolve([{ path: 'src/Kiosk.tsx' }]),
    } as never);
    const gate = input(reads());
    const result = await verifyHandler(
      {
        ...gate,
        repositoryId: 'repo-1',
        upstreamRead: gate.upstream,
        phase: null,
        reviewed: undefined,
        activityType: 'local_verification',
      } as unknown as AgentContext,
      runner,
    );
    expect(runs).toBe(2);
    expect(result.status, result.errorMessage).toBe('success');
    expect(result.outputData).toMatchObject({
      decision: 'approved',
      failedList: [],
      checks: [
        {
          ok: true,
          flaky: {
            exitCode: 1,
            failingTests: ['src/SimulatorScreen.test.tsx > simulator > shows'],
          },
        },
      ],
    });
    expect(readReviewerVerdict(result.outputData ?? {}).completion?.assessments).toMatchObject([
      { eligible: true },
    ]);
  });
});

describe('a check that fails twice at the merge gate, against the current base', () => {
  const BASE = 'd734e29'.padEnd(40, '0');
  const BASE_DIR = '/not-on-disk/aggregate.base';
  const TEST_NAME = 'src/SimulatorScreen.test.tsx > simulator > shows';
  const failing = {
    name: 'check',
    command: 'npm run check',
    ok: false,
    exitCode: 1,
    outputTail: ` FAIL  ${TEST_NAME}`,
  };
  async function mergeGate(onBase: 'passes' | 'fails' | 'cannot open') {
    const removed: string[] = [];
    registerChangeRequestService({
      findById: () => Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1', baseSha: BASE }),
    } as never);
    registerCrStore({ read: () => Promise.resolve(null) } as never);
    registerGitService({
      snapshotWorkingTree: () => Promise.resolve(TREE),
      openBaseCheckout: (_repo: string, _cr: string, sha: string) =>
        onBase === 'cannot open'
          ? Promise.reject(new Error('the disk is full'))
          : Promise.resolve({ path: BASE_DIR, sha }),
      removeBaseCheckout: () => {
        removed.push(BASE_DIR);
        return Promise.resolve();
      },
    } as never);
    const runs: string[] = [];
    const runner: IVerificationRunner = {
      fingerprintInputs: () =>
        Promise.resolve({
          packageManager: 'npm',
          quickCommands: ['npm run check'],
          install: false,
          env: 'env',
          declared: '',
          worktree: 'worktree',
        }),
      verify: (worktreePath) => {
        runs.push(worktreePath);
        const ok = worktreePath === BASE_DIR && onBase === 'passes';
        return Promise.resolve({
          packageManager: 'npm',
          checks: [ok ? { ...failing, ok: true, exitCode: 0, outputTail: '' } : failing],
        });
      },
    };
    const gate = input(reads());
    const result = await verifyHandler(
      {
        ...gate,
        repositoryId: 'repo-1',
        upstreamRead: gate.upstream,
        phase: null,
        reviewed: undefined,
        activityType: 'local_verification',
      } as unknown as AgentContext,
      runner,
    );
    return { result, runs, removed };
  }

  it('passing on the base, it goes to the developer inside the accepted plan’s work', async () => {
    const { result, runs, removed } = await mergeGate('passes');
    expect(runs).toEqual(['/not-on-disk/aggregate', '/not-on-disk/aggregate', BASE_DIR]);
    expect(removed).toEqual([BASE_DIR]);
    expect(result.status).toBe('success');
    expect(result.outputData).toMatchObject({
      decision: 'rejected',
      failedList: [
        {
          source: 'verifier',
          files: ['README.md', ...PLAN],
          completion: { action: { owner: { capability: 'repair_here' } } },
        },
      ],
    });
    const output = result.outputData as { failedList: { output: string }[]; comments: string };
    expect(output.failedList[0]?.output).toContain('verification.change_failed');
    expect(output.failedList[0]?.output).toContain(TEST_NAME);
  });

  it('failing on the base too, it parks once naming the base commit and the failing test', async () => {
    const { result, removed } = await mergeGate('fails');
    expect(removed).toEqual([BASE_DIR]);
    expect(result.status).toBe('blocked');
    expect(result.parkOutcome).toEqual({ kind: 'failure', reason: 'environment' });
    expect(result.outputData).toMatchObject({
      summary: 'the base fails the same check',
      environmentFailure: true,
    });
    expect(result.errorMessage).toContain('npm run check also fails on the base d734e29');
    expect(result.errorMessage).toContain(TEST_NAME);
    expect(result.errorMessage).toContain('update the base');
  });

  it('with a base that cannot be checked, attribution stays unknown and the park says which evidence is missing', async () => {
    const { result } = await mergeGate('cannot open');
    expect(result.outputData).toMatchObject({
      decision: 'rejected',
      failedList: [
        { files: [], completion: { action: { owner: { capability: 'environment_recovery' } } } },
      ],
    });
    const output = result.outputData as { failedList: { output: string }[] };
    expect(output.failedList[0]?.output).toContain(
      'the base could not be checked: the disk is full',
    );
  });
});

describe('whole-tree aggregate approval at final submission', () => {
  const captured = { tree: 'dispatch-tree', exclusion: DELIVERY_TREE_EXCLUSION };
  it('refuses a tree changed after the aggregate reviewer was dispatched', () => {
    expect(
      aggregateStalenessOf(undefined, null, {
        captured,
        current: { ...captured, tree: 'changed-tree' },
      }),
    ).toMatchObject({ status: 'stale' });
    expect(aggregateStalenessOf(undefined, null, { captured, current: captured })).toEqual({
      status: 'current',
    });
  });
  it('preserves historical aggregate record-only interpretation', () => {
    expect(aggregateStalenessOf(undefined, null)).toEqual({ status: 'current' });
    expect(
      aggregateStalenessOf(undefined, { recordId: 'new-fix', activityType: 'developer' }),
    ).toMatchObject({ status: 'stale' });
  });
});
