// C22 of the doer/reviewer circumstances matrix (`doer-reviewer-circumstances.spec.ts`): the
// tree under review taken by REAL git on the worktree made a repository, so the `real` project
// (_plans/fake-only-build-gate.md). Every other row stays in the gate, on fakes.

/* eslint-disable security/detect-non-literal-fs-filename -- temporary worktrees under the OS tmpdir */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { PlanFile, SubmitFileChangesInput } from '@rogo/api-schemas';
import { submitFileChangesSchema } from '@rogo/api-schemas';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import type { ActivityOutput } from '../../../src/change-requests/core/domain/activity-output.js';
import {
  ASSURANCE_LEVEL_KEY,
  ASSURANCE_PINNED_KEY,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import type { CorrectionDelivery } from '../../../src/change-requests/core/domain/design-correction.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerActivityCatalog,
  resetActivityCatalog,
} from '../../../src/change-requests/core/ports/ActivityCatalog.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerReviewFollowUps,
  resetReviewFollowUps,
} from '../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import {
  ContractRejectedError,
  finalizeContractOutput,
} from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import { pinDeliveredTree } from '../../../src/change-requests/core/review-protocol/delivered-tree.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { DELIVERED_TREE_KEY } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  registerCrRunTools,
  resetCrRunTools,
} from '../../../src/change-requests/core/run-tools/registry.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';
import type { ExecuteActivityFnResult } from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import type {
  ExecuteFn,
  GateConvergenceDeps,
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { runToolTable } from '../../../src/infrastructure/run-tools.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityCatalog } from '../../../src/shared/core/ports/__fakes__/FakeActivityCatalog.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { FakeReviewFollowUps } from '../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';
import { detailedDesignPayload } from '../../_helpers/detailed-design-record.js';
import { LevelWorld, type RunResult, WORLD_CR } from '../../_helpers/doer-reviewer-world.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
import { TestStepComments } from '../../_helpers/store-records.js';
import { storeRuns } from '../../_helpers/store-runs.js';
import { detailGateContext } from '../../fixtures/behaviour-baseline/cr-14.js';

// ── the change request's steps, as today's default CR table places them ──────────────────────

const STEP = {
  triage: 'default-cr-1--design_triage/cycle-1',
  architect: 'default-cr-2--solution_architect/cycle-1',
  designReview: (cycle = 1, level = 2) =>
    `default-cr-3--design_review_l${String(level)}/cycle-${String(cycle)}`,
  architectRevise: (cycle: number) => `default-cr-3--solution_architect/cycle-${String(cycle)}`,
  detail: 'default-cr-4--detailed_design/cycle-1',
  detailReview: (cycle = 1, level = 2) =>
    `default-cr-5--detailed_design_review_l${String(level)}/cycle-${String(cycle)}`,
  detailRevise: (cycle: number) => `default-cr-5--detailed_design/cycle-${String(cycle)}`,
  planner: 'default-cr-6--release_planner/cycle-1',
  planReview: (cycle = 1, level = 2) =>
    `default-cr-7--plan_review_l${String(level)}/cycle-${String(cycle)}`,
} as const;

// ── the gate: `runGateCycle` over today's rows, every dispatch a real run ─────────────────────

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in these runs
  },
};
const PATCHED: PatchCheck = () => true;

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

// A gate row of today's default tables, by its producer and the table it is in.
function gateOf(
  kind: 'cr' | 'phase',
  producer: string,
  config: Partial<GateStep['config']> = {},
): GateStep {
  const gate = buildDefaultDefinition(kind).steps.find(
    (step): step is GateStep =>
      step.kind === 'gate_cycle' && step.config.producerActivityType === producer,
  );
  if (gate === undefined) throw new Error(`the ${kind} table has no ${producer} gate`);
  return { ...gate, config: { ...gate.config, ...config } };
}

interface Dispatch {
  activityType: string;
  cycle: number;
  recordId: string;
  failedList: readonly FailedEntry[];
  priorComments: readonly string[];
  reviewedDeliveries: readonly CorrectionDelivery[] | undefined;
}

// What the gate is handed back: the run's record, as the executor returns it.
function resultOf(recordId: string, outputData: Record<string, unknown>): ExecuteActivityFnResult {
  return {
    activityRecordId: recordId,
    result: { status: 'success', outputData: outputData as ActivityOutput, artifacts: [] },
  };
}

function runResultOf(run: RunResult): ExecuteActivityFnResult {
  if (run.delivered) return resultOf(run.id, run.record.outputData ?? {});
  return {
    activityRecordId: run.id,
    result: { status: 'failed', outputData: null, artifacts: [], errorMessage: run.message ?? '' },
  };
}

interface GateWorld {
  dispatched: Dispatch[];
  execute: ExecuteFn;
}

// The gate's execute: each dispatch is one real run in the world, under the step key the
// executor gives it, told the level the gate resolved. `reviewed` answers the deliveries the
// workflow captures for a reviewer (today: the plan review's, `reviewedDesignDeliveries`).
function gateWorld(
  levels: LevelWorld,
  step: GateStep,
  options: {
    phaseId?: string;
    planPhaseId?: string;
    scenarioOf?: (activityType: string, cycle: number) => ContractScenario;
    reviewed?: (activityType: string) => Promise<CorrectionDelivery[] | undefined>;
    system?: (activityType: string) => Record<string, unknown> | null;
    // The step id's prefix, as the executor keys a phase step (`phase-<n>--`, `phaseStepId`);
    // absent: `phase:<phaseId>/`, which no gate position resolves.
    stepIdPrefix?: string;
  } = {},
): GateWorld {
  const dispatched: Dispatch[] = [];
  const execute: ExecuteFn = async (input) => {
    const cycle = input.cycle ?? 1;
    const prefix =
      options.stepIdPrefix ?? (options.phaseId === undefined ? '' : `phase:${options.phaseId}/`);
    const stepKey = `${prefix}${step.id}--${input.activityType}/cycle-${String(cycle)}`;
    const system = options.system?.(input.activityType) ?? null;
    if (system !== null) {
      const id = levels.put({
        id: `system-${String(dispatched.length + 1)}-${input.activityType}`,
        activityType: input.activityType,
        phaseId: options.phaseId ?? null,
        inputData: { stepKey },
        outputData: system,
      });
      dispatched.push({
        activityType: input.activityType,
        cycle,
        recordId: id,
        failedList: [],
        priorComments: [],
        reviewedDeliveries: undefined,
      });
      return resultOf(id, system);
    }
    const reviewedDeliveries = await options.reviewed?.(input.activityType);
    const run = await levels.run(input.activityType, {
      stepKey,
      cycle,
      scenario: options.scenarioOf?.(input.activityType, cycle) ?? 'full',
      phaseId: options.phaseId ?? null,
      planPhaseId: options.planPhaseId ?? null,
      stepParameters: { ...input.parameters, cycle },
      ...(input.failedList !== undefined && { failedList: input.failedList }),
      ...(reviewedDeliveries !== undefined && { reviewedDeliveries }),
    });
    dispatched.push({
      activityType: input.activityType,
      cycle,
      recordId: run.id,
      failedList: input.failedList ?? [],
      priorComments: input.priorComments ?? [],
      reviewedDeliveries,
    });
    return runResultOf(run);
  };
  return { dispatched, execute };
}

function gateState(options: { phaseId?: string; assurance?: number } = {}) {
  return {
    correlationId: 'corr-levels',
    changeRequestId: WORLD_CR,
    currentPhaseId: options.phaseId ?? null,
    cyclesUsedByStep: new Map<number, number>(),
    convergence: {
      patched: () => true,
      checkpoints: () => Promise.resolve({ text: '' }),
    } satisfies GateConvergenceDeps,
    ...(options.assurance !== undefined && {
      inheritedAssurance: {
        [ASSURANCE_LEVEL_KEY]: options.assurance,
        [ASSURANCE_PINNED_KEY]: true,
      },
    }),
  };
}

async function runGate(state: ReturnType<typeof gateState>, step: GateStep, gate: GateWorld) {
  return runGateCycle(state, step, gate.execute, () => Promise.resolve(), NO_HUMAN, PATCHED);
}

let world: LevelWorld | null = null;
beforeEach(() => {
  // The run tool table, as `wireSharedPorts` registers it (model-step-tools 1.1).
  registerCrRunTools(runToolTable());
});

afterEach(() => {
  resetCrRunTools();
  world?.close();
  world = null;
});

const LOCAL_VERIFICATION_PASSED = {
  shape: 'system_result',
  summary: 'verification passed',
  decision: 'approved',
  comments: '',
  checks: [],
};

// ── the developer and its code review ───────────────────────────────────────────────────────

const UNIT = 'apps/api/test/unit/reminders.spec.ts';
const E2E = 'apps/api/test/e2e/reminders.e2e.spec.ts';
const LAST = 'phase-2';

function planStep(id: string, files: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Step ${id}`,
    does: ['It does the step.'],
    files,
    doneMeans: ['It is written and typechecked.'],
    after: [],
    status: 'pending',
    ...extra,
  };
}

// Two phases; the last one's step writes and verifies the e2e spec. At `minimal` the steps carry
// the requirement ids they verify — the source the check reads where no detailed design ran.
function remindersPlan(depth: 'full' | 'minimal'): PlanFile {
  const verifies = (ids: string[]) => (depth === 'minimal' ? { verifies: ids } : {});
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Reminders.',
    status: 'approved',
    phases: [
      {
        id: 'P1',
        title: 'The sender',
        status: 'pending',
        satisfies: ['R1'],
        files: ['src/sender.ts'],
        beyondCode: [],
        steps: [
          planStep('S1', ['src/sender.ts', UNIT], {
            verifiedBy: { specs: [UNIT] },
            ...verifies(['R1']),
          }),
        ],
      },
      {
        id: 'P2',
        title: 'The schedule',
        status: 'pending',
        satisfies: ['R2'],
        files: ['src/schedule.ts'],
        beyondCode: [],
        steps: [
          planStep('S1', ['src/schedule.ts', E2E], {
            verifiedBy: { specs: [E2E] },
            ...verifies(['R2']),
          }),
        ],
      },
    ],
  } as unknown as PlanFile;
}

const NAMED_TESTS = [
  "it('sends on the schedule', () => {});",
  "it('shows the sent state', () => {});",
  '',
].join('\n');

function writeFile(root: string, file: string, content = '// x\n'): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
}

// The change request at its last phase: the plan, the repository's required verification script
// (the spec manifest), the tree before the developer's run, and — at full depth — the detailed
// design whose `verification` names a spec per requirement, its record the real contract's.
function atLastPhase(depth: 'full' | 'minimal', tree: readonly string[]): LevelWorld {
  const levels = LevelWorld.open();
  levels.intake();
  levels.plan = remindersPlan(depth);
  levels.settings = {
    verification: {
      scripts: { 'browser-smoke': { command: 'scripts/verification-smoke.sh' } },
      requiredScripts: ['browser-smoke'],
    },
  };
  for (const file of ['src/sender.ts', 'src/schedule.ts']) writeFile(levels.worktree, file);
  for (const spec of tree) writeFile(levels.worktree, spec, NAMED_TESTS);
  levels.store.implementationPhases.set(LAST, {
    id: LAST,
    changeRequestId: WORLD_CR,
    phaseNumber: 2,
  } as never);
  if (depth === 'full') {
    const payload = {
      ...detailedDesignPayload({ files: [{ path: 'src/sender.ts' }, { path: 'src/schedule.ts' }] }),
      verification: [
        {
          requirementId: 'R1',
          method: 'test',
          shape: 'example',
          strategy: 'The unit spec shows it.',
          specs: [UNIT],
          cases: ['sends on the schedule'],
        },
        {
          requirementId: 'R2',
          method: 'test',
          shape: 'example',
          strategy: 'The e2e spec shows it.',
          specs: [E2E],
          cases: ['shows the sent state'],
        },
      ],
    } as SubmitDetailedDesignInput;
    levels.put({
      id: 'detail',
      activityType: 'detailed_design',
      inputData: { stepKey: STEP.detail },
      outputData: { ...detailedDesignContract.toOutput(payload, detailGateContext()) },
    });
  } else {
    // The plan the planner delivered, which the plan file is written from: its steps' `verifies`
    // are the planner's verification source (5.1), read off its record.
    levels.put({
      id: 'planner',
      activityType: 'release_planner',
      inputData: { stepKey: STEP.planner },
      outputData: {
        shape: 'structured',
        payload: levels.plan,
        toldParameters: { detailedDesign: 'skipped' },
      },
    });
  }
  return levels;
}

function fileChange(filePath: string, operation: 'create' | 'modify' | 'delete', isTest = false) {
  return { filePath, operation, isTest, summary: [`${operation}s ${filePath}.`] };
}

function delivery(changes: ReturnType<typeof fileChange>[]): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['Reminders are scheduled.'],
    fileChanges: changes,
    steps: [{ step: 'S1', status: 'done' }],
  });
}

describe('the developer and its code review — the tree under review, by real git', () => {
  // Through `runGateCycle`: the phase gate on a delivery whose tree (`deliveredTree`, stamped by
  // the executor) is not the one under review — a file written after the delivery. Phase 4: the
  // gate refuses the verdict as stale, naming both digests. The tree is stamped as the executor
  // stamps it since 4.3 — under `delivered`, marked with the exclusion set it was taken with (a
  // tree without the marker is a legacy one, never compared) — and the tree under review is taken
  // by real git, on the worktree made a repository. The phase's steps are keyed as the executor
  // keys them (`phase-<n>--<stepId>`), so code review finds its place in the gate and the delivery
  // it reviews.
  it('C22: code review of a tree other than the delivered one — refused as stale, naming both digests', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    await simpleGit(world.worktree).init();
    registerGitService(
      new SimpleGitService(
        world.worktree,
        new FakeGitAuthProvider(),
        () => Promise.resolve(''),
        () => Promise.resolve(''),
      ),
    );
    try {
      const developer = await world.run('developer', {
        stepKey: 'phase-2--default-phase-1--developer/cycle-1',
        phaseId: LAST,
        planPhaseId: 'P2',
        payload: delivery([fileChange('src/schedule.ts', 'modify')]),
        documents: null,
      });
      expect(developer.delivered).toBe(true);
      const output = developer.record.outputData ?? {};
      world.store.activityRecords.set(developer.id, {
        ...developer.record,
        outputData: {
          ...output,
          delivered: {
            ...(output['delivered'] as Record<string, unknown>),
            [DELIVERED_TREE_KEY]: 'tree-delivered',
            treeExclusion: DELIVERY_TREE_EXCLUSION,
          },
        },
      });
      writeFile(world.worktree, 'src/schedule.ts', '// changed after the delivery\n');
      const step = gateOf('phase', 'developer');
      const gate = gateWorld(world, step, {
        phaseId: LAST,
        planPhaseId: 'P2',
        system: (type) => (type === 'local_verification' ? LOCAL_VERIFICATION_PASSED : null),
        stepIdPrefix: 'phase-2--',
      });
      const result = await runGate(gateState({ assurance: 2, phaseId: LAST }), step, gate);
      expect(gate.dispatched.map((call) => call.activityType)).toContain('code_review_l2');
      expect(result.status).not.toBe('success');
      expect(result.errorMessage).toMatch(/stale/i);
      expect(result.errorMessage).toContain('tree-delivered');
    } finally {
      resetGitService();
    }
  });

  // C22 on the finalize path (plan 4.3: "person/hosted verdicts through `contract-finalize.ts`
  // fill `reviewed` too"): a person's code review, finalized from its committed file, on the
  // developer's tree pinned as the executor pins it. Changed since: refused as stale — the ticket
  // stays pending (`ContractRejectedError`), never the plain human-verdict envelope. Unchanged: it
  // delivers and names what it judged.
  it('C22 (a person’s verdict, finalized from its committed file) — refused as stale; on the delivered tree it names the delivery it judged', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    const levels = world;
    await simpleGit(levels.worktree).init();
    registerGitService(
      new SimpleGitService(
        levels.worktree,
        new FakeGitAuthProvider(),
        () => Promise.resolve(''),
        () => Promise.resolve(''),
      ),
    );
    const definition = activityTypeDefinition('code_review_l2');
    if (definition === null) throw new Error('code_review_l2 is not defined');
    levels.store.activities.set('code_review_l2', {
      activityType: 'code_review_l2',
      displayName: 'Code review',
      description: null,
      mode: 'interactive',
      role: definition.role,
      outputShape: 'structured',
      contextRequirements: definition.contextRequirements as unknown as Record<string, unknown>,
      structuredContract: definition.structuredContract,
      promptTemplatePath: null,
      sortOrder: 1,
      isActive: true,
      createdAt: new Date(),
    } as never);
    registerActivityCatalog(new FakeActivityCatalog(levels.store));
    registerArtifactPersister(new FakeArtifactPersister(levels.store));
    registerStepCommentService(new TestStepComments(levels.store));
    registerAuditEmitter(new FakeAuditEmitter());
    registerReviewFollowUps(new FakeReviewFollowUps());
    registerPhaseService(storeRuns({ memory: levels.store, rows: 'known' }).phases);
    try {
      const developer = await levels.run('developer', {
        stepKey: 'phase-2--default-phase-1--developer/cycle-1',
        phaseId: LAST,
        planPhaseId: 'P2',
        payload: delivery([fileChange('src/schedule.ts', 'modify')]),
        documents: null,
      });
      expect(developer.delivered).toBe(true);
      const pinned = await pinDeliveredTree(
        {
          changeRequestId: WORLD_CR,
          worktreePath: levels.worktree,
          crDocsDir: `${levels.worktree}/_rogo/change-requests/CR-1-levels`,
          repositoryId: 'repo-levels',
        },
        developer.id,
      );
      const output = levels.record(developer.id).outputData ?? {};
      levels.store.activityRecords.set(developer.id, {
        ...levels.record(developer.id),
        outputData: {
          ...output,
          delivered: { ...(output['delivered'] as Record<string, unknown>), ...pinned },
        },
      });
      // The verdict the person commits: the canned review's, judged on this very delivery.
      const canned = await levels.run('code_review_l2', {
        stepKey: 'phase-2--default-phase-2--code_review_l2/cycle-1',
        phaseId: LAST,
        planPhaseId: 'P2',
        assuranceLevel: 2,
        scenario: 'full',
      });
      expect(canned.delivered).toBe(true);
      expect(canned.record.outputData?.['reviewed']).toMatchObject({
        recordId: developer.id,
        delivered: pinned.deliveredTree,
      });
      const committed = canned.record.outputData?.['payload'];
      const ticketOf = (recordId: string): InteractiveTicketRow => {
        levels.put({
          id: recordId,
          activityType: 'code_review_l2',
          phaseId: LAST,
          status: 'running',
          inputData: {
            stepKey: 'phase-2--default-phase-2--code_review_l2/cycle-1',
            parameters: { cycle: 1, assuranceLevel: 2 },
          },
        });
        return {
          id: `ticket-${recordId}`,
          changeRequestId: WORLD_CR,
          phaseId: LAST,
          activityType: 'code_review_l2',
          activityRecordId: recordId,
          kind: 'user_session',
          status: 'pending',
          outcome: null,
          comments: null,
          crNumber: 1,
          crSlug: 'levels',
          repositoryId: 'repo-levels',
          worktreePath: levels.worktree,
          branch: 'feature/cr-1-levels',
          stepKey: 'phase-2--default-phase-2--code_review_l2/cycle-1',
          promptSeed: null,
          priorComments: [],
          assigneeUserId: null,
          correlationId: 'corr-person',
          createdAt: new Date(),
          resolvedAt: null,
          resolvedByUserId: null,
        };
      };

      writeFile(levels.worktree, 'src/schedule.ts', '// changed after the delivery\n');
      const refused = finalizeContractOutput(ticketOf('person-stale'), committed);
      await expect(refused).rejects.toThrow(ContractRejectedError);
      await expect(refused).rejects.toThrow(/stale review/);
      await expect(refused).rejects.toThrow(pinned.deliveredTree);

      writeFile(levels.worktree, 'src/schedule.ts');
      const finalized = await finalizeContractOutput(ticketOf('person-current'), committed);
      expect(finalized).not.toBeNull();
      expect(levels.record('person-current').outputData?.['reviewed']).toMatchObject({
        recordId: developer.id,
        delivered: pinned.deliveredTree,
      });
    } finally {
      resetGitService();
      resetActivityCatalog();
      resetArtifactPersister();
      resetStepCommentService();
      resetAuditEmitter();
      resetReviewFollowUps();
      resetPhaseService();
    }
  });
});
