// Phase 5.4 companion to doer-reviewer-circumstances.spec.ts: actual developer/reviewer
// contracts, accepted plan, headless host, quick-check cache, managed verifier and closer.
/* eslint-disable security/detect-non-literal-fs-filename -- LevelWorld owns this temporary worktree */
import { mkdir, writeFile } from 'node:fs/promises';
import type { CompletionAssessment, SubmitFileChangesInput } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type { IHeadlessAgentRunner } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { nullCodeReviewPayload } from '../../../src/change-requests/core/activities/code-review/null-payload.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import { DEVELOPER_SELF_REVIEW } from '../../../src/change-requests/core/activities/developer/self-review.js';
import { phaseDeliveryCompletion } from '../../../src/change-requests/core/activities/phase-completion.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import { authorizationForAssessment } from '../../../src/change-requests/core/doer-reviewer/completion-authorizations.js';
import { completionParkOf } from '../../../src/change-requests/core/doer-reviewer/completion-routing.js';
import { completionSourceReceipt } from '../../../src/change-requests/core/doer-reviewer/completion-source-receipts.js';
import { WORK_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  deliveryAmendmentPatch,
  readDelivery,
  readDoerDelivery,
  recordCompletion,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { completionGateHandoffOf } from '../../../src/change-requests/core/domain/completion-action-routing.js';
import type { UpstreamReads } from '../../../src/change-requests/core/domain/prior-output.js';
import { parkOfStepOutcome } from '../../../src/change-requests/core/domain/step-park-outcome.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerProducedDocumentRepository,
  resetProducedDocumentRepository,
} from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
  type VerificationCheck,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  deliveredTreePort,
  pinDeliveredTree,
} from '../../../src/change-requests/core/review-protocol/delivered-tree.js';
import { failedListOfRound } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  outOfBoundsOf,
  TREE_REASON,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { evaluateSubmission } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { completeAcceptedSubmission } from '../../../src/change-requests/core/structured-contract/completion/revalidate-submission.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  type CrRunContext,
  createEngine,
  createFinalizeHost,
} from '../../../src/change-requests/core/structured-contract/engine.js';
import { publishManagedCompletionReceipt } from '../../../src/change-requests/core/verification/publish-completion-receipt.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { closePhaseHandler } from '../../../src/change-requests/infrastructure/agents/system/close-phase.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeReviewFollowUps } from '../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import { FakeVerificationRunner } from '../../../src/shared/core/ports/__fakes__/FakeVerificationRunner.js';
import { worktreeKey } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { LevelWorld, WORLD_CR } from '../../_helpers/doer-reviewer-world.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';
import { readFixtureJson } from '../../fixtures/behaviour-baseline/pinned.js';

const REPO = 'repo-levels';
const PHASE = 'phase-1';
const QUICK = 'pnpm check';
const MANAGED = 'pnpm e2e:smoke';
const BEFORE = '# levels\n';
const AFTER = '# levels\nOne requested line.\n';
const EXPORT = '_rogo/change-requests/CR-1-levels/steps/current/trace.ndjson';
const report: SubmitFileChangesInput = {
  summary: ['Added exactly one README line.'],
  fileChanges: [
    {
      filePath: 'README.md',
      operation: 'modify' as const,
      isTest: false,
      summary: ['Added the requested line.'],
    },
  ],
  steps: [{ step: 'S1', status: 'done' as const }],
};
function check(command: string, over: Partial<VerificationCheck> = {}): VerificationCheck {
  return {
    name: command === QUICK ? 'lint' : 'browser-smoke',
    command,
    ok: true,
    exitCode: 0,
    outputTail: 'passed',
    ...over,
  };
}

let world: LevelWorld;
let git: FakeGitService;
let persister: FakeArtifactPersister;
let runner: FakeVerificationRunner;
let trace: string[];
let quickResult: VerificationCheck;
let managedResult: VerificationCheck;
let quickCommand: string;
let base: string;
const policyInput = {
  completionInput: { level: 'developer', aggregate: false },
  completionPolicy: WORK_COMPLETION,
  completionGeneration: 0,
};

function reads(developer?: string): UpstreamReads {
  const planner = {
    recordId: 'accepted-plan',
    output: world.record('accepted-plan').outputData ?? {},
  };
  const sources = [
    planner,
    ...(developer === undefined
      ? []
      : [{ recordId: developer, output: world.record(developer).outputData ?? {} }]),
  ];
  return {
    levelDoers: new Set(['release_planner', 'developer']),
    deliveries: new Map([
      ['release_planner', planner],
      ...(developer === undefined ? [] : [['developer', sources[1]] as const]),
    ] as [string, typeof planner][]),
    deliveriesById: new Map(sources.map((source) => [source.recordId, source])),
  };
}
function context(id: string, activityType = 'developer', developer?: string): CrRunContext {
  return {
    activityRecordId: id,
    agentId: 'agent-1',
    repositoryId: REPO,
    changeRequestId: WORLD_CR,
    phaseId: PHASE,
    planPhaseId: 'P1',
    activityType,
    crNumber: 1,
    crSlug: 'levels',
    crTitle: 'One line',
    worktreePath: world.worktree,
    crDocsDir: `${world.worktree}/_rogo/change-requests/CR-1-levels`,
    stepKey: `phase-1--default-phase-${activityType === 'developer' ? '1' : '2'}--${activityType}/cycle-1`,
    stepParameters: { cycle: 1, assuranceLevel: 2 },
    priorOutputs: {},
    documents: null,
    today: '2026-11-13',
    upstream: [{ level: 'planner', recordId: 'accepted-plan' }],
    ...(developer === undefined ? {} : { reviewed: { level: 'developer', recordId: developer } }),
    completionInput: policyInput.completionInput,
    completionPolicy: WORK_COMPLETION,
    generation: 0,
  };
}
function put(id: string, activityType: string, developer?: string): void {
  const ctx = context(id, activityType, developer);
  world.put({
    id,
    activityType,
    phaseId: PHASE,
    status: 'running',
    inputData: {
      ...policyInput,
      stepKey: ctx.stepKey,
      upstream: ctx.upstream,
      ...(ctx.reviewed === undefined ? {} : { reviewed: ctx.reviewed }),
    },
  });
}
function engine() {
  return createEngine({
    ...specRunTools(),
    persister,
    comments: new TestStepComments(world.store),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(world.store),
      followUps: new FakeReviewFollowUps(),
      definitionOf: () => Promise.resolve(world.definition()),
      deliveredTrees: deliveredTreePort(),
    },
  });
}
function agentContext(id: string, developer: string): AgentContext {
  return {
    ...context(id, 'phase_closer', developer),
    changeRequestNumber: 1,
    changeRequestSlug: 'levels',
    repositoryId: REPO,
    upstreamRead: reads(developer),
    phase: {
      phaseId: PHASE,
      phaseNumber: 1,
      totalPhases: 1,
      description: 'One README line',
      files: ['README.md'],
      steps: [],
    },
  } as unknown as AgentContext;
}
async function runDeveloper(resume = false, payload = report) {
  if (!resume) put('developer-1', 'developer');
  const model: IHeadlessAgentRunner = {
    async run(params) {
      trace.push('host:developer');
      const submit = params.sessionTools?.tools.find(
        (tool) => tool.name === developerContract.submitTool,
      );
      if (submit === undefined) throw new Error('actual developer submit tool missing');
      await submit.handler(payload, {
        callId: 'one-line',
        emitEvent: vi.fn(),
      } as unknown as SessionToolContext);
      for (let turn = 0; turn < 4; turn++) {
        const answer = await params.onTurnEnd?.({
          trigger: 'end_turn',
          turns: [],
          finalText: 'Submitted the README line.',
        });
        if (answer == null) break;
        const selfReview = answer.includes(DEVELOPER_SELF_REVIEW.ask);
        trace.push(selfReview ? 'host:self-review' : 'host:diagnosis');
      }
      await params.onFollowUpBoundReached?.({
        trigger: 'end_turn',
        turns: [],
        finalText: 'Submitted.',
      });
      return noRun();
    },
  };
  const outcome = await engine().runActivity(
    { contract: developerContract, activityRole: 'developer' },
    createHeadlessHost(
      model,
      {
        prompt: 'Add one README line only.',
        cwd: world.worktree,
        model: 'fixture',
        authMode: 'none',
      },
      undefined,
      completionWorkspaceFor({
        repositoryId: REPO,
        changeRequestId: WORLD_CR,
        worktreePath: world.worktree,
        crDocsDir: context('developer-1').crDocsDir,
        activityRecordId: 'developer-1',
      }),
    ),
    context('developer-1'),
  );
  expect(outcome.delivered).toBe(true);
  if (outcome.delivered) {
    const pinned = await pinDeliveredTree(context('developer-1'), 'developer-1');
    await persister.mergeOutputData(
      'developer-1',
      deliveryAmendmentPatch(outcome.output, { delivered: pinned }),
    );
  }
  world.record('developer-1').status =
    outcome.delivered && outcome.completionHandoff !== undefined ? 'blocked' : 'success';
  return outcome;
}
async function runCommittedDeveloper(payload = report) {
  put('developer-1', 'developer');
  const ctx = context('developer-1');
  trace.push('host:committed-developer');
  const workspace = completionWorkspaceFor({
    repositoryId: REPO,
    changeRequestId: WORLD_CR,
    worktreePath: world.worktree,
    crDocsDir: ctx.crDocsDir,
    activityRecordId: 'developer-1',
  });
  const outcome = await engine().runActivity(
    { contract: developerContract, activityRole: 'developer' },
    createFinalizeHost(payload, (input, accepted) =>
      completeAcceptedSubmission(input, accepted, workspace, {
        fresh: true,
        persistValidation: (id, patch) => persister.mergeOutputData(id, patch),
      }),
    ),
    ctx,
  );
  if (!outcome.delivered) throw new Error(outcome.message);
  const pinned = await pinDeliveredTree(ctx, 'developer-1');
  await persister.mergeOutputData(
    'developer-1',
    deliveryAmendmentPatch(outcome.output, { delivered: pinned }),
  );
  world.record('developer-1').status =
    outcome.completionHandoff === undefined ? 'success' : 'blocked';
  return outcome;
}

function invalidAcceptance(
  assessment: CompletionAssessment,
  invalidity: 'target' | 'generation' | 'condition' | 'check-waiver',
) {
  const grant = authorizationForAssessment({
    id: 'source-grant',
    actor: 'owner',
    reason: 'Exact source acceptance',
    kind: 'gate_override',
    generation: 0,
    recordId: 'review-1',
    assessment,
  });
  if (grant === null) throw new Error('Bound source grant missing');
  switch (invalidity) {
    case 'target': {
      return { assessment, authorization: { ...grant, targetAttempt: 'another-review' } };
    }
    case 'generation': {
      return {
        assessment,
        authorization: { ...grant, binding: { ...grant.binding, generation: 999 } },
      };
    }
    case 'condition': {
      return { assessment, authorization: { ...grant, conditionIds: ['unrelated-check'] } };
    }
    case 'check-waiver': {
      return { assessment, authorization: { ...grant, kind: 'check_waiver' as const } };
    }
  }
}

async function reviewAndClose() {
  put('review-1', 'code_review_l2', 'developer-1');
  trace.push('host:review');
  const review = await engine().runActivity(
    { contract: codeReviewContract, activityRole: 'reviewer' },
    createFinalizeHost(nullCodeReviewPayload('minimal')),
    context('review-1', 'code_review_l2', 'developer-1'),
  );
  trace.push('host:closer');
  const closed = await closePhaseHandler(agentContext('closer-1', 'developer-1'));
  return { review, closed };
}

beforeEach(async () => {
  world = LevelWorld.open();
  trace = [];
  quickCommand = QUICK;
  quickResult = check(QUICK);
  managedResult = check(MANAGED);
  git = new FakeGitService(world.store);
  await git.createWorktree(REPO, WORLD_CR, 'feature/readme', 'main');
  const tree = world.store.worktrees.get(worktreeKey(REPO, WORLD_CR));
  if (tree === undefined) throw new Error('fake worktree missing');
  world.store.worktreesByPath.set(world.worktree, tree);
  registerGitService(git);
  await git.writeFile(world.worktree, 'README.md', BEFORE);
  base = await git.snapshotWorkingTree(world.worktree);
  await git.writeFile(world.worktree, 'README.md', AFTER);
  await writeFile(`${world.worktree}/README.md`, AFTER);
  const cr = world.store.changeRequests.get(WORLD_CR);
  if (cr === undefined) throw new Error('fixture change request missing');
  Object.assign(cr, { targetBranch: 'main', featureBranchName: 'feature/readme', baseSha: base });
  registerPhaseService({
    findById: () =>
      Promise.resolve({
        id: PHASE,
        changeRequestId: WORLD_CR,
        phaseNumber: 1,
        commitSha: 'readme-commit',
      }),
    findByCrId: () => Promise.resolve([{ id: PHASE, phaseNumber: 1, commitSha: null }]),
  } as never);
  registerFunctionalAreaListStore({
    current: () => Promise.resolve({ revision: 0, entries: [], gated: false }),
  } as never);
  registerProducedDocumentRepository(new FakeProducedDocumentRepository(world.store));
  persister = new FakeArtifactPersister(world.store);
  registerArtifactPersister(persister);
  registerKeptChecksStore(new InMemoryKeptChecksStore());
  world.settings = {
    verification: {
      install: false,
      commands: [QUICK, MANAGED],
      scripts: {
        'browser-smoke': { command: MANAGED, timeoutMs: 1_200_000 },
      },
      requiredScripts: ['browser-smoke'],
    },
  };
  runner = Object.assign(
    new FakeVerificationRunner((_root, options) => {
      const commands = (options?.commands ?? [quickCommand, MANAGED]).filter(
        (command) => !options?.excludeCommands?.includes(command),
      );
      trace.push(...commands.map((command) => `run:${command}`));
      return {
        packageManager: 'pnpm',
        checks: commands.map((command) =>
          command === MANAGED ? managedResult : { ...quickResult, command },
        ),
      };
    }),
    {
      fingerprintInputs: (_root: string, options: VerifyOptions) =>
        Promise.resolve({
          packageManager: 'pnpm',
          quickCommands: [quickCommand].filter(
            (command) => !options.excludeCommands?.includes(command),
          ),
          install: false,
          env: 'fixture-env',
          declared: '',
          worktree: 'one-line-worktree',
        }),
    },
  );
  registerVerificationRunner(runner);
  const plan = nullReleasePlanPayload('minimal');
  const phase = plan.phases[0];
  if (phase?.steps[0] === undefined) throw new Error('fixture plan missing');
  phase.files = [{ path: 'README.md', status: 'existing' }];
  phase.steps[0].files = ['README.md'];
  phase.steps[0].doneMeans = ['README.md contains exactly the requested line.'];
  delete phase.steps[0].verifiedBy;
  world.put({
    id: 'accepted-plan',
    activityType: 'release_planner',
    outputData: writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'One README line, verified by inspection', payload: plan },
      { identity: { recordId: 'accepted-plan', levelId: 'planner' } },
    ),
  });
});
afterEach(() => {
  resetCrStore();
  resetGitService();
  resetArtifactPersister();
  resetPhaseService();
  resetFunctionalAreaListStore();
  resetProducedDocumentRepository();
  resetKeptChecksStore();
  resetVerificationRunner();
  world.close();
});

async function savedManagedReceipt() {
  createFakeCrDocument(world.store, WORLD_CR, { generation: 0, status: 'implementation' });
  const store = new FakeCrStore(world.store);
  registerCrStore(store);
  put('managed-1', 'local_verification', 'developer-1');
  // These cases exercise the full managed receipt and its publication/fencing. Phase-level
  // quick-only selection and reuse are covered independently in verification-gates.spec.ts.
  const ctx = {
    ...agentContext('managed-1', 'developer-1'),
    activityType: 'local_verification',
    phase: null,
    upstreamRead: {
      ...reads('developer-1'),
      acceptedPhases: {
        level: 'developer',
        producer: 'developer',
        phases: [
          {
            recordId: 'developer-1',
            output: world.record('developer-1').outputData ?? {},
            phaseId: PHASE,
          },
        ],
        fix: null,
      },
    },
  };
  const result = await verifyHandler(ctx, runner);
  expect(result.status).toBe(managedResult.timedOut === true ? 'blocked' : 'success');
  // The real executor closes the verifier record before it calls this publication adapter.
  expect(
    readDelivery(world.record('developer-1').outputData).completion?.externalSourceAssessments,
  ).toBeUndefined();
  await store.attempts.update('managed-1', {
    outputData: result.outputData,
    status: result.status,
    completedAt: new Date(),
  });
  await publishManagedCompletionReceipt(store, ctx);
  const assessment = completionSourceReceipt(result.outputData, 'verification');
  if (assessment === null) throw new Error('managed receipt missing');
  return { store, ctx, result, assessment };
}

async function invalidateManagedReceipt(
  invalidity: string,
  saved: Awaited<ReturnType<typeof savedManagedReceipt>>,
) {
  const { store, assessment, result } = saved;
  switch (invalidity) {
    case 'missing': {
      world.store.activityRecords.delete('managed-1');
      return;
    }
    case 'unfinished': {
      await store.attempts.update('managed-1', { status: 'in_progress', completedAt: null });
      return;
    }
    case 'foreign': {
      world.record('managed-1').changeRequestId = 'another-cr';
      return;
    }
    case 'settings': {
      world.settings = { verification: { commands: [QUICK, MANAGED], install: true } };
      return;
    }
    case 'raw-payload': {
      const producer = world.record('developer-1').outputData;
      const read = readDoerDelivery(producer);
      // Corrupt the saved candidate while retaining its old stamp and current proof pointers.
      await store.attempts.update('developer-1', {
        outputData: {
          ...producer,
          payload: { ...read.payload, summary: ['Changed without a matching stamp'] },
        },
      });
      return;
    }
    case 'payload': {
      const producer = world.record('developer-1').outputData;
      if (producer === null) throw new Error('fixture producer missing');
      const changedProducer = writeDoerDelivery(
        deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
        {
          summary: 'Changed report',
          payload: { ...report, summary: ['Changed after verification'] },
        },
        { identity: { recordId: 'developer-1', levelId: 'developer' } },
      );
      await store.attempts.update('developer-1', {
        outputData: recordCompletion(
          changedProducer,
          readDelivery(producer).completion ?? { assessments: [] },
        ),
      });
      return;
    }
  }
  const binding = {
    ...assessment.binding,
    ...(invalidity === 'generation' ? { generation: 999 } : {}),
    ...(invalidity === 'policy' ? { conditionSetRevision: 'changed-policy' } : {}),
    ...(invalidity === 'profile' ? { verificationProfile: 'completion' } : {}),
    ...(invalidity === 'coverage' ? { commands: [QUICK] } : {}),
  };
  const conditions = (assessment.conditions ?? []).filter(
    (condition) => invalidity !== 'coverage' || condition.source.id !== MANAGED,
  );
  const changed = assessCompletion({
    ...assessment,
    binding,
    conditions: conditions.map((condition) =>
      invalidity === 'derived'
        ? { ...condition, owner: { ...condition.owner, recordId: 'review-1' } }
        : condition,
    ),
    evidence: (assessment.evidence ?? [])
      .filter((fact) => conditions.some((condition) => condition.id === fact.conditionId))
      .map((fact) => ({ ...fact, binding })),
    authorizations: [],
  });
  if (result.outputData === null) throw new Error('fixture managed output missing');
  const outputData = recordCompletion(
    { ...result.outputData },
    {
      assessments: [changed],
      current: changed.inputDigest,
      sourceAssessments: [{ source: 'verification', inputDigest: changed.inputDigest }],
    },
  );
  await store.attempts.update('managed-1', { outputData });
  const producer = world.record('developer-1').outputData;
  if (producer === null) throw new Error('fixture producer missing');
  await store.attempts.update('developer-1', {
    outputData: recordCompletion(producer, {
      assessments: [],
      externalSourceAssessments: [
        { source: 'verification', recordId: 'managed-1', inputDigest: changed.inputDigest },
      ],
    }),
  });
}

describe('one-line circumstances through actual completion contracts', () => {
  it('joins the actual saved managed verifier to review and closure by exact reference', async () => {
    await runDeveloper();
    const { store, ctx, assessment } = await savedManagedReceipt();
    const producer = world.record('developer-1').outputData;
    expect(readDelivery(producer).completion?.externalSourceAssessments).toEqual([
      { source: 'verification', recordId: 'managed-1', inputDigest: assessment.inputDigest },
    ]);
    expect(
      readDelivery(producer).completion?.assessments.some(
        (receipt) => receipt.inputDigest === assessment.inputDigest,
      ),
    ).toBe(false);
    await publishManagedCompletionReceipt(store, ctx);
    const prepared = await codeReviewContract.buildGateContext({
      ...context('review-1', 'code_review_l2'),
      upstream: reads('developer-1'),
      persister,
    });
    expect(prepared.verificationCompletion).toMatchObject({
      eligible: true,
      binding: { verificationProfile: 'managed' },
    });
    const { review, closed } = await reviewAndClose();
    expect(review.delivered).toBe(true);
    expect(closed.status).toBe('success');
    await store.attempts.update('review-1', { status: 'success', completedAt: new Date() });
    await publishManagedCompletionReceipt(
      store,
      context('review-1', 'code_review_l2', 'developer-1'),
    );
    put('closer-1', 'phase_closer', 'developer-1');
    await store.attempts.update('closer-1', {
      outputData: closed.outputData,
      status: 'success',
      completedAt: new Date(),
    });
    await publishManagedCompletionReceipt(
      store,
      context('closer-1', 'phase_closer', 'developer-1'),
    );
    expect(
      readDelivery(world.record('developer-1').outputData).completion?.externalSourceAssessments,
    ).toEqual([
      { source: 'verification', recordId: 'managed-1', inputDigest: assessment.inputDigest },
    ]);
    expect(completionSourceReceipt(closed.outputData, 'verification')).toMatchObject({
      eligible: true,
      binding: { verificationProfile: 'managed' },
    });
    expect(trace.filter((entry) => entry.startsWith('run:'))).toEqual([
      `run:${QUICK}`,
      `run:${MANAGED}`,
    ]);
  });

  it('closes after the review and the committer write their records into the CR docs folder', async () => {
    await runDeveloper();
    const { store, ctx } = await savedManagedReceipt();
    await publishManagedCompletionReceipt(store, ctx);
    put('review-1', 'code_review_l2', 'developer-1');
    const review = await engine().runActivity(
      { contract: codeReviewContract, activityRole: 'reviewer' },
      createFinalizeHost(nullCodeReviewPayload('minimal')),
      context('review-1', 'code_review_l2', 'developer-1'),
    );
    expect(review.delivered).toBe(true);
    // What code_review_l2 and phase_committer write after local_verification.
    const docs = '_rogo/change-requests/CR-1-levels';
    await git.writeFile(world.worktree, `${docs}/implementation/code-review.md`, '# Review\n');
    await git.writeFile(world.worktree, `${docs}/plan.yaml`, 'phases: [{ status: done }]\n');
    const closed = await closePhaseHandler(agentContext('closer-1', 'developer-1'));
    expect(closed.status).toBe('success');
    expect(completionSourceReceipt(closed.outputData, 'verification')).toMatchObject({
      eligible: true,
    });
  });

  it('keeps a self-owned final-fix managed execution local without a circular reference', async () => {
    await runDeveloper();
    createFakeCrDocument(world.store, WORLD_CR, { generation: 0, status: 'implementation' });
    const store = new FakeCrStore(world.store);
    registerCrStore(store);
    const upstream = reads('developer-1');
    const source = upstream.deliveries.get('developer');
    if (source === undefined) throw new Error('fixture producer missing');
    const ctx = {
      ...agentContext('developer-1', 'developer-1'),
      activityType: 'developer',
      phase: null,
      completionInput: { level: 'developer', aggregate: true },
      upstreamRead: {
        ...upstream,
        aggregate: { level: 'developer', producer: 'developer', phases: [], fix: source },
      },
    };
    const result = await verifyHandler(ctx, runner);
    const part = readDelivery(result.outputData).completion;
    if (part == null) throw new Error('self-owned execution receipt missing');
    const outputData = recordCompletion(source.output, part);
    await store.attempts.update('developer-1', {
      outputData,
      status: 'success',
      completedAt: new Date(),
    });
    await publishManagedCompletionReceipt(store, ctx);
    const saved = world.record('developer-1').outputData;
    expect(readDelivery(saved).completion?.externalSourceAssessments).toBeUndefined();
    expect(completionSourceReceipt(saved, 'verification')).toMatchObject({
      eligible: true,
      targetAttempt: 'developer-1',
      binding: { verificationProfile: 'managed' },
    });
    const prepared = await codeReviewContract.buildGateContext({
      ...context('review-1', 'code_review_l2'),
      upstream: reads('developer-1'),
      persister,
    });
    expect(prepared.verificationCompletion?.eligible).toBe(true);
  });

  it.each([
    'exact',
    'missing',
    'foreign',
    'payload',
    'raw-payload',
  ] as const)('an aggregate candidate failure uses only its %s saved fix authority', async (authority) => {
    await runDeveloper();
    createFakeCrDocument(world.store, WORLD_CR, { generation: 0, status: 'implementation' });
    const store = new FakeCrStore(world.store);
    registerCrStore(store);
    const record = world.record('developer-1');
    record.phaseId = null;
    record.inputData = {
      ...record.inputData,
      failedList: [
        {
          source: 'verifier',
          reviewer: 'earlier_review',
          recordId: 'prior-review',
          output: 'Fix the requested README line',
          files: ['README.md'],
        },
      ],
    };
    const upstream = reads('developer-1');
    const fix = upstream.deliveries.get('developer');
    if (fix === undefined) throw new Error('fixture fix missing');
    const executionContext = agentContext('managed-1', 'developer-1');
    switch (authority) {
      case 'missing': {
        world.store.activityRecords.delete('developer-1');
        break;
      }
      case 'foreign': {
        record.changeRequestId = 'another-cr';
        break;
      }
      case 'raw-payload': {
        const read = readDoerDelivery(record.outputData);
        await store.attempts.update('developer-1', {
          outputData: {
            ...record.outputData,
            payload: { ...read.payload, summary: ['Changed without matching identity'] },
          },
        });
        break;
      }
      case 'payload': {
        const changed = writeDoerDelivery(
          deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
          { summary: 'Other report', payload: { ...report, summary: ['Changed candidate'] } },
          { identity: { recordId: 'developer-1', levelId: 'developer' } },
        );
        await store.attempts.update('developer-1', { outputData: changed });
        break;
      }
      default: {
        break;
      }
    }
    managedResult = check(MANAGED, {
      name: 'install',
      ok: false,
      exitCode: 1,
      outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE src/unrelated.ts',
    });
    const ctx = {
      ...executionContext,
      activityType: 'local_verification',
      phase: null,
      completionInput: { level: 'developer', aggregate: true },
      // A validator's own list cannot replace the exact fix's saved scope.
      failedList: [
        {
          source: 'verifier' as const,
          reviewer: 'unrelated',
          recordId: null,
          output: 'unrelated',
          files: ['src/unrelated.ts'],
        },
      ],
      upstreamRead: {
        ...upstream,
        aggregate: { level: 'developer', producer: 'developer', phases: [], fix },
      },
    };
    const result = await verifyHandler(ctx, runner);
    const failed = failedListOfRound([
      {
        validator: 'local_verification',
        recordId: 'managed-1',
        outputData: result.outputData == null ? null : { ...result.outputData },
      },
    ]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      source: 'verifier',
      files: authority === 'exact' ? ['README.md'] : [],
      completion: {
        action: {
          owner: { capability: authority === 'exact' ? 'repair_here' : 'person_correction' },
          permittedWork: authority === 'exact' ? ['README.md'] : [],
        },
      },
    });
    expect(trace.filter((entry) => entry.startsWith('run:'))).toEqual([
      `run:${QUICK}`,
      `run:${MANAGED}`,
    ]);
  });

  it('requires managed proof when local quick proof has passed', async () => {
    await runDeveloper();
    const prepared = await codeReviewContract.buildGateContext({
      ...context('review-1', 'code_review_l2'),
      upstream: reads('developer-1'),
      persister,
    });
    expect(prepared.verificationCompletion?.eligible).toBe(false);
    expect(prepared.verificationCompletion?.binding.verificationProfile).toBe('completion');
    expect((await closePhaseHandler(agentContext('closer-1', 'developer-1'))).status).toBe(
      'blocked',
    );
    expect(trace.filter((entry) => entry.startsWith('run:'))).toEqual([`run:${QUICK}`]);
  });

  it.each([
    'configuration',
    'manifest',
  ] as const)('a managed run with unavailable %s records typed recovery without executing a command', async (kind) => {
    await runDeveloper();
    if (kind === 'configuration')
      world.settings = { verification: { requiredScripts: ['missing'] } };
    const ctx = {
      ...agentContext('managed-1', 'developer-1'),
      activityType: 'local_verification',
      phase: null,
      ...(kind === 'manifest' ? { upstreamRead: reads() } : {}),
    };
    const result = await verifyHandler(ctx, runner);
    expect(result.status).toBe('blocked');
    expect(completionSourceReceipt(result.outputData, 'verification')).toMatchObject({
      eligible: false,
      evidence: [{ state: 'unavailable' }],
    });
    const failed = failedListOfRound([
      {
        validator: 'local_verification',
        recordId: 'managed-1',
        outputData: result.outputData == null ? null : { ...result.outputData },
      },
    ]);
    expect(completionGateHandoffOf(failed)?.parkOutcome).toEqual({
      kind: 'failure',
      reason: 'environment',
    });
    expect(trace.filter((entry) => entry.startsWith('run:'))).toEqual([`run:${QUICK}`]);
  });

  it.each([
    'timeout',
    'unknown',
    'candidate',
  ] as const)('the final managed %s rejection carries typed bounded routing without diagnostic scope', async (kind) => {
    await runDeveloper();
    managedResult = check(MANAGED, {
      name: kind === 'candidate' ? 'install' : 'browser-smoke',
      ok: false,
      exitCode: 1,
      ...(kind === 'timeout' ? { timedOut: true } : {}),
      outputTail: kind === 'candidate' ? 'ERR_PNPM_OUTDATED_LOCKFILE' : 'src/unrelated.ts: broken',
    });
    const { result } = await savedManagedReceipt();
    const failed = failedListOfRound([
      {
        validator: 'local_verification',
        recordId: 'managed-1',
        outputData: result.outputData == null ? null : { ...result.outputData },
      },
    ]);
    expect(failed).toHaveLength(1);
    const entry = failed[0];
    expect(entry).toMatchObject({
      source: 'verifier',
      completion: {
        action: {
          owner: {
            capability: kind === 'candidate' ? 'person_correction' : 'environment_recovery',
          },
          permittedWork: [],
        },
      },
    });
    expect(entry).toHaveProperty('files', []);
    expect(completionGateHandoffOf(failed)?.parkOutcome ?? null).toEqual({
      kind: 'failure',
      reason: kind === 'candidate' ? 'design_correction' : 'environment',
    });
  });

  it.each([
    'missing',
    'unfinished',
    'foreign',
    'generation',
    'policy',
    'profile',
    'derived',
    'settings',
    'payload',
    'coverage',
    'raw-payload',
  ] as const)('a %s managed reference never falls back to an earlier quick pass', async (invalidity) => {
    await runDeveloper();
    const saved = await savedManagedReceipt();
    await invalidateManagedReceipt(invalidity, saved);
    const prepared = await codeReviewContract.buildGateContext({
      ...context('review-1', 'code_review_l2'),
      upstream: reads('developer-1'),
      persister,
    });
    expect(prepared.verificationCompletion?.eligible).toBe(false);
    expect(
      prepared.verificationCompletion?.evidence?.every((fact) => fact.state === 'unavailable'),
    ).toBe(true);
    expect(codeReviewContract.gate(nullCodeReviewPayload('minimal'), prepared)).not.toBeNull();
    const closed = await closePhaseHandler(agentContext('closer-1', 'developer-1'));
    expect(closed.status).toBe('blocked');
    expect(trace.filter((entry) => entry.startsWith('run:'))).toEqual([
      `run:${QUICK}`,
      `run:${MANAGED}`,
    ]);
  });

  it('keeps the exact README scope, reuses eligible quick checks and still executes required managed proof before review and closure', async () => {
    await git.writeFile(world.worktree, EXPORT, '{}\n');
    await runDeveloper();
    const saved = world.record('developer-1').outputData;
    expect(readDelivery(saved).payload).toMatchObject(report);
    const scope = completionSourceReceipt(saved, 'scope');
    expect(scope).toMatchObject({ eligible: true, unresolved: [], advisory: [] });
    expect(await git.readFile(REPO, WORLD_CR, 'README.md')).toBe(AFTER);
    const deliveredTree = readDelivery(saved).delivered.deliveredTree;
    if (deliveredTree === null) throw new Error('Delivered tree missing');
    expect(await git.diffTrees(world.worktree, base, deliveredTree)).toEqual([
      { path: 'README.md', status: 'modified' },
    ]);
    const { result: managed } = await savedManagedReceipt();
    expect(managed.status).toBe('success');
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[1]?.options?.requiredScripts?.map((script) => script.command)).toEqual([
      MANAGED,
    ]);
    const outcomes = await reviewAndClose();
    if (!outcomes.review.delivered) throw new Error(outcomes.review.message);
    expect(outcomes.review).toMatchObject({ delivered: true });
    expect(outcomes.closed.status).toBe('success');
    expect(trace).toEqual([
      'host:developer',
      'host:self-review',
      `run:${QUICK}`,
      `run:${MANAGED}`,
      'host:review',
      'host:closer',
    ]);
    const before = readFixtureJson('behaviour-baseline/completion-policy/verification-pass.json');
    expect(before).toMatchObject({
      disposition: 'preserved',
      input: { checks: [{ command: QUICK }] },
      managed: { outputData: { checks: [{ command: QUICK }] } },
    });
    expect((before['invocations'] as { consumer: string }[]).map((call) => call.consumer)).toEqual([
      'completion',
      'managed',
    ]);
    expect(trace.filter((entry) => entry === `run:${QUICK}`)).toHaveLength(1);
  });

  it('retains unrelated timeout diagnostics once and resumes verification without opening unrelated files', async () => {
    quickResult = check(QUICK, {
      ok: false,
      exitCode: -1,
      timedOut: true,
      outputTail: 'src/unrelated.ts: suggestion before timeout',
    });
    await git.writeFile(world.worktree, EXPORT, '{}\n');
    await runDeveloper();
    const saved = readDelivery(world.record('developer-1').outputData);
    expect(saved.completion?.handoff?.assessment.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          owner: expect.objectContaining({ capability: 'environment_recovery' }),
          permittedWork: [],
        }),
      ]),
    );
    const handoff = saved.completion?.handoff;
    if (handoff === undefined) throw new Error('timeout handoff missing');
    expect(parkOfStepOutcome(completionParkOf(handoff))).toMatchObject({
      kind: 'environment',
      allowedInputs: ['resume', 'redo'],
    });
    expect(saved.payload).toMatchObject(report);
    expect(
      saved.completion?.assessments.filter((assessment) =>
        assessment.conditions?.some((condition) => condition.source.kind === 'verification'),
      ),
    ).toHaveLength(1);
    expect(trace).toEqual(['host:developer', 'host:self-review', `run:${QUICK}`]);
    const before = readFixtureJson(
      'behaviour-baseline/completion-policy/verification-timeout.json',
    );
    expect(before).toMatchObject({
      disposition: 'phase-2',
      input: { checks: [{ command: QUICK, timedOut: true }] },
    });
    expect((before['invocations'] as { consumer: string }[]).map((call) => call.consumer)).toEqual([
      'completion',
      'managed',
    ]);
    expect(await git.readFile(REPO, WORLD_CR, 'src/unrelated.ts')).toBeNull();
    quickResult = check(QUICK);
    await runDeveloper(true);
    expect(
      readDelivery(world.record('developer-1').outputData).completion?.handoff,
    ).toBeUndefined();
    expect(trace.filter((entry) => entry === 'host:developer')).toHaveLength(1);
    expect((await savedManagedReceipt()).result).toMatchObject({
      status: 'success',
    });
    const outcomes = await reviewAndClose();
    if (!outcomes.review.delivered) throw new Error(outcomes.review.message);
    expect(outcomes.closed.status).toBe('success');
    expect(trace).toEqual([
      'host:developer',
      'host:self-review',
      `run:${QUICK}`,
      `run:${QUICK}`,
      `run:${MANAGED}`,
      'host:review',
      'host:closer',
    ]);
  });

  it('a demonstrated candidate regression remains mandatory when the reviewer submits approve', async () => {
    quickCommand = 'pnpm install --frozen-lockfile';
    const settings = world.settings['verification'] as { commands: string[] };
    settings.commands = [quickCommand, MANAGED];
    quickResult = check(quickCommand, {
      name: 'install',
      ok: false,
      exitCode: 1,
      outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE: manifests and lockfile disagree',
    });
    const delivered = await runCommittedDeveloper();
    expect(delivered.completionHandoff?.assessment.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          owner: expect.objectContaining({ capability: 'repair_here' }),
          permittedWork: ['README.md'],
          evidence: expect.objectContaining({ attribution: 'candidate', state: 'failed' }),
        }),
      ]),
    );
    put('review-1', 'code_review_l2', 'developer-1');
    trace.push('host:review');
    await expect(
      engine().runActivity(
        { contract: codeReviewContract, activityRole: 'reviewer' },
        createFinalizeHost(nullCodeReviewPayload('minimal')),
        context('review-1', 'code_review_l2', 'developer-1'),
      ),
    ).rejects.toThrow('unsuccessful');
    // Even a direct approving submit cannot erase the retained execution evidence.
    const reviewInput: GateContextInput = {
      ...context('review-1', 'code_review_l2'),
      persister,
      upstream: reads('developer-1'),
    };
    const prepared = await codeReviewContract.buildGateContext(reviewInput);
    expect(codeReviewContract.gate(nullCodeReviewPayload('minimal'), prepared)).not.toBeNull();
    trace.push('host:closer');
    const closed = await closePhaseHandler(agentContext('closer-1', 'developer-1'));
    expect(closed.status).toBe('blocked');
    expect(trace).toEqual([
      'host:committed-developer',
      `run:${quickCommand}`,
      'host:review',
      'host:closer',
    ]);
    expect(await git.readFile(REPO, WORLD_CR, 'package.json')).toBeNull();
  });

  it.each([
    'target',
    'generation',
    'condition',
    'check-waiver',
  ] as const)('an invalid %s grant cannot authorize a blocked plan condition for review or closure', async (invalidity) => {
    await runDeveloper(false, {
      ...report,
      steps: [
        { step: 'S1', status: 'blocked', note: 'The requested README condition is not satisfied.' },
      ],
    });
    const upstream = reads('developer-1');
    const assessment = phaseDeliveryCompletion({
      transition: 'approve_delivery',
      targetAttempt: 'review-1',
      upstream,
      delivery: upstream.deliveries.get('developer'),
      phase: { phaseId: PHASE, phaseNumber: 1 },
      generation: 0,
      policyRevision: WORK_COMPLETION.revision,
      level: 'developer',
      contractId: 'developer@1',
    });
    const invalid = invalidAcceptance(assessment, invalidity);
    const input: GateContextInput = {
      ...context('review-1', 'code_review_l2'),
      persister,
      upstream,
      acceptedCompletions: [invalid],
    };
    const prepared = await codeReviewContract.buildGateContext(input);
    expect(codeReviewContract.gate(nullCodeReviewPayload('minimal'), prepared)).toContain(
      'mandatory completion',
    );
    const { review, closed } = await reviewAndClose();
    expect(review.delivered).toBe(false);
    expect(closed.status).toBe('blocked');
    expect(readDelivery(world.record('developer-1').outputData).payload).toHaveProperty(
      'steps.0.status',
      'blocked',
    );
    expect(trace).toEqual([
      'host:developer',
      'host:self-review',
      `run:${QUICK}`,
      'host:review',
      'host:closer',
    ]);
  });

  it('the actual revise gate shows the reviewer an unreported authored policy edit outside README bounds while generated exports grant no files', async () => {
    await runDeveloper();
    const saved = readDelivery(world.record('developer-1').outputData);
    world.put({
      id: 'verification-before-revise',
      activityType: 'local_verification',
      phaseId: PHASE,
      status: 'failed',
      outputData: {
        shape: 'system_result',
        summary: 'README correction requested',
        comments: 'README.md: correct only the requested line',
      },
    });
    const revise = {
      baseRecordId: 'developer-1',
      basePhaseId: PHASE,
      baseDigest: payloadDigest(saved.payload),
      basePayload: saved.payload,
      baseTree: saved.delivered.deliveredTree,
      treeExclude: await deliveredTreePort().exclusionOf(context('developer-1')),
      failedList: [
        {
          source: 'verifier' as const,
          recordId: 'verification-before-revise',
          reviewer: 'local_verification',
          output: 'README.md: correct only the requested line',
          files: ['README.md'],
        },
      ],
    };
    const prepared = await developerContract.prepareRevise?.({
      ...context('developer-revise'),
      upstream: reads(),
      revise,
    });
    expect(prepared?.failedList).toEqual(revise.failedList);
    await git.writeFile(world.worktree, EXPORT, '{"later":true}\n');
    const policy = '_rogo/standards/unrelated.md';
    await git.writeFile(world.worktree, policy, 'Unrequested authored policy.\n');
    await mkdir(`${world.worktree}/_rogo/standards`, { recursive: true });
    await writeFile(`${world.worktree}/${policy}`, 'Unrequested authored policy.\n');
    const gateContext = await developerContract.buildGateContext({
      ...context('developer-revise'),
      upstream: reads(),
      persister,
      revise,
    });
    const result = await evaluateSubmission(developerContract, gateContext, report, {
      worktreeRoot: world.worktree,
    });
    expect(result).toMatchObject({
      context: { reviseWork: { treeChanges: [{ path: policy, status: 'added' }] } },
    });
    if (result.kind !== 'accepted') throw new Error(JSON.stringify(result));
    expect(outOfBoundsOf(developerContract, result.payload, result.context)).toEqual([
      { part: policy, entries: [], reason: TREE_REASON, reowes: [] },
    ]);
    expect(result.payload.revisedPaths).toEqual([policy]);
  });
});
