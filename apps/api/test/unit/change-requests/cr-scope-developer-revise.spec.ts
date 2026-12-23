/* eslint-disable security/detect-non-literal-fs-filename */
// The developer fixes at change-request scope (final-review-sends-fixes-to-developer 2.1, 2.2):
// after the final review rejects, the developer runs a revise in no phase. Its context has no
// phase plan and no phase files — the failed list's files stand in; its base is its latest
// accepted delivery of ANY phase (phase 2's when phase 2 was last), `basePhaseId` and the
// delivered tree kept — until the final gate holds a delivery of its own; and what changed on the
// branch since that delivery that is only Rogo's records or a merge from origin is not counted
// against it by the revise-scope rule.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '../../../src/agent-execution/core/domain/agent.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import { DEVELOPER_CONTRACT_ID } from '../../../src/change-requests/core/activities/developer/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/index.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getActivityRecordRepository } from '../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import { DELIVERED_TREE_KEY } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseBaseOf } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { ContextGatherer } from '../../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

registerActivityContracts();

// ── fixtures ─────────────────────────────────────────────────────────────────

const CR_ID = 'cr-1';
// The final review's developer: a CR step (`default-cr-10`), no phase.
const FINAL_KEY = (cycle: number) => `default-cr-10--developer/cycle-${String(cycle)}`;
const PHASE_OPENING_KEY = (phase: number) =>
  `phase-${String(phase)}--default-phase-1--developer/cycle-1`;
const PHASE_GATE_KEY = (phase: number, cycle: number) =>
  `phase-${String(phase)}--default-phase-2--developer/cycle-${String(cycle)}`;

// The definition the change request froze, step 9 as the final review gate whatever the code
// default is today: the developer produces it, verification and the final review validate it.
function finalReviewDefinition(): DefinitionSnapshot {
  const cr = buildDefaultDefinition('cr');
  return {
    cr: {
      ...cr,
      steps: cr.steps.map((step) =>
        step.stepIndex === 9 && step.kind === 'gate_cycle'
          ? {
              ...step,
              config: {
                ...step.config,
                producerActivityType: 'developer',
                validatorActivityTypes: ['local_verification', 'cr_reviewer'],
              },
            }
          : step,
      ),
    },
    phase: buildDefaultDefinition('phase'),
  };
}

function report(...files: string[]): SubmitFileChangesInput {
  return {
    summary: ['The phase works.'],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: [`Changed ${filePath}.`],
    })),
    steps: [{ step: 'S1', status: 'done' }],
  };
}

// The final review's rejection, as a failed entry: a file of phase 1's, which phase 2's report
// never named.
const REJECTED: FailedEntry = {
  source: 'reviewer',
  reviewer: 'cr_reviewer',
  producer: 'developer',
  obligationId: 'rule.logger-only#1',
  ledgerDigest: 'd1',
  deliveryRecordId: 'p2-r2',
  reason: 'Logs with console.',
  toHold: 'Log through getLogger.',
  anchor: 'src/p1.ts:3',
  findingId: 'f1',
};

let minute = 0;
function row(
  id: string,
  over: Partial<ActivityRecordRow> & { stepKey: string; tree?: string; payload?: unknown },
): ActivityRecordRow {
  minute += 1;
  const { stepKey, tree, payload, ...rest } = over;
  const at = new Date(Date.UTC(2026, 9, 1, 0, minute));
  return {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'developer',
    agentId: 'agent-1',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey },
    outputData: {
      shape: 'structured',
      contractId: DEVELOPER_CONTRACT_ID,
      payload: payload ?? report('src/x.ts'),
      ...(tree !== undefined && { [DELIVERED_TREE_KEY]: tree }),
    },
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...rest,
  };
}

// Two phases, each delivered; phase 2's code review sent it back once, so its last delivery is
// its gate's round-2 revise. Then the final review's round 1 rejected.
function history(): ActivityRecordRow[] {
  minute = 0;
  return [
    row('p1-open', {
      stepKey: PHASE_OPENING_KEY(1),
      phaseId: 'phase-1',
      tree: 'tree-p1',
      payload: report('src/p1.ts'),
    }),
    row('p2-open', {
      stepKey: PHASE_OPENING_KEY(2),
      phaseId: 'phase-2',
      tree: 'tree-p2a',
      payload: report('src/p2.ts'),
    }),
    row('p2-r2', {
      stepKey: PHASE_GATE_KEY(2, 2),
      phaseId: 'phase-2',
      tree: 'tree-p2b',
      payload: report('src/p2.ts', 'src/p2b.ts'),
    }),
    // What does not count: a failed developer run, and one whose payload no longer reads.
    row('p2-failed', {
      stepKey: PHASE_GATE_KEY(2, 3),
      phaseId: 'phase-2',
      status: 'failed',
      tree: 'tree-failed',
    }),
    row('p2-unreadable', {
      stepKey: PHASE_GATE_KEY(2, 3),
      phaseId: 'phase-2',
      tree: 'tree-unreadable',
      payload: { nonsense: true },
    }),
    // The committer's record: another activity type, never the developer's base.
    row('p2-commit', {
      stepKey: 'phase-2--default-phase-3--phase_committer/cycle-1',
      phaseId: 'phase-2',
      activityType: 'phase_committer',
      outputData: { committed: true },
    }),
  ];
}

function finalRun(cycle: number, failedList: FailedEntry[] = [REJECTED]): ActivityRecordRow {
  return row('final-run', {
    stepKey: FINAL_KEY(cycle),
    status: 'running',
    inputData: { stepKey: FINAL_KEY(cycle), failedList },
    outputData: null,
    completedAt: null,
  });
}

function baseOf(records: readonly ActivityRecordRow[], stepKey: string) {
  const state = protocolRunState({
    definition: finalReviewDefinition(),
    changeRequestId: CR_ID,
    stepKey,
    activityType: 'developer',
    activityRecordId: 'final-run',
    side: 'doer',
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
  return {
    state,
    revise: reviseBaseOf({
      activityType: 'developer',
      activityRecordId: 'final-run',
      records,
      deliveries: state.reviseDeliveries,
    }),
  };
}

// ── 2.2: the base ────────────────────────────────────────────────────────────

describe('a change-request-scope developer revise: its base', () => {
  it('is phase 2’s last delivery when phase 2 was last — basePhaseId and its tree kept', () => {
    const records = [...history(), finalRun(2)];
    const { state, revise } = baseOf(records, FINAL_KEY(2));
    // The final gate itself holds no developer delivery: its history is not widened.
    expect(state.position?.producer).toBe('developer');
    expect(state.deliveries.some((delivery) => delivery.record.activityType === 'developer')).toBe(
      false,
    );
    expect(revise).toMatchObject({
      baseRecordId: 'p2-r2',
      basePhaseId: 'phase-2',
      baseTree: 'tree-p2b',
      failedList: [REJECTED],
    });
    expect(revise?.basePayload).toEqual(report('src/p2.ts', 'src/p2b.ts'));
  });

  it('reads the latest in finish order, not in the order the records are listed', () => {
    const records = [...history(), finalRun(2)].toReversed();
    expect(baseOf(records, FINAL_KEY(2)).revise?.baseRecordId).toBe('p2-r2');
  });

  it('is phase 1’s when phase 1 finished last (a redone phase), whatever the phase number', () => {
    const records = history();
    const redone = row('p1-redo', {
      stepKey: PHASE_GATE_KEY(1, 2),
      phaseId: 'phase-1',
      tree: 'tree-p1-redo',
      payload: report('src/p1.ts'),
    });
    expect(baseOf([...records, redone, finalRun(2)], FINAL_KEY(2)).revise).toMatchObject({
      baseRecordId: 'p1-redo',
      basePhaseId: 'phase-1',
      baseTree: 'tree-p1-redo',
    });
  });

  it('is the final gate’s own delivery once it holds one (round 2 on): the latest wins', () => {
    const own = row('final-fix-1', {
      stepKey: FINAL_KEY(2),
      tree: 'tree-fix-1',
      payload: report('src/p1.ts'),
    });
    const { state, revise } = baseOf([...history(), own, finalRun(3)], FINAL_KEY(3));
    expect(state.reviseDeliveries).toBe(state.deliveries);
    expect(revise).toMatchObject({
      baseRecordId: 'final-fix-1',
      basePhaseId: null,
      baseTree: 'tree-fix-1',
    });
  });

  it('is no revise without a failed list, nor with no developer delivery at all', () => {
    expect(baseOf([...history(), finalRun(2, [])], FINAL_KEY(2)).revise).toBeUndefined();
    expect(baseOf([finalRun(2)], FINAL_KEY(2)).revise).toBeUndefined();
  });

  it('leaves a phase gate’s revise as it was: its own gate’s deliveries only', () => {
    // Phase 1's code review sends phase 1 back after phase 2 delivered (a later phase's records
    // are on the change request): phase 1's revise still bases on phase 1's.
    const records = [
      ...history(),
      row('final-run', {
        stepKey: PHASE_GATE_KEY(1, 2),
        phaseId: 'phase-1',
        status: 'running',
        inputData: { stepKey: PHASE_GATE_KEY(1, 2), failedList: [REJECTED] },
        outputData: null,
        completedAt: null,
      }),
    ];
    const { state, revise } = baseOf(records, PHASE_GATE_KEY(1, 2));
    expect(state.reviseDeliveries).toBe(state.deliveries);
    expect(revise?.baseRecordId).toBe('p1-open');
  });
});

// ── 2.2: what the scope rule counts since that base (real git) ───────────────

// ── 2.1 + 2.2: the context the gatherer builds ───────────────────────────────

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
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

describe('a change-request-scope developer revise: its context', () => {
  let harness: TestHarness;
  let worktree: string;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-cr-scope-gather-'));
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Two phases', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    const docs = path.join(worktree, crDocsDirRel(cr.crNumber, cr.slug));
    await mkdir(docs, { recursive: true });
    // The last phase's phase plan, left on the branch.
    await writeFile(path.join(docs, 'phase-plan.md'), '# Phase 2 plan\n');
    vi.spyOn(getGitService(), 'resolveWorktreePath').mockResolvedValue(worktree);
    const definition = finalReviewDefinition();
    await getChangeRequestService().recordDefinition(crId, {
      ...definition,
      hash: hashDefinitions(definition),
    });
    const developer = harness.store.activities.get('developer');
    if (developer === undefined) throw new Error('developer missing');
    harness.store.activities.set('developer', {
      ...developer,
      structuredContract: DEVELOPER_CONTRACT_ID,
      contextRequirements: [
        { kind: 'phase_plan_doc' },
        { kind: 'source_files_in_phase' },
      ] as unknown as Record<string, unknown>,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetAllPorts();
    await rm(worktree, { recursive: true, force: true });
  });

  const gather = (stepKey: string, phaseId?: string) =>
    new ContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'developer',
      changeRequestId: crId,
      activityRecordId: 'final-run',
      stepKey,
      ...(phaseId !== undefined && { phaseId }),
      agentConfig: STUB_CONFIG,
      failedList: [REJECTED],
    });

  it('builds without a phase: no phase plan (the last phase’s is on the branch), no phase files', async () => {
    vi.spyOn(getActivityRecordRepository(), 'listForChangeRequest').mockResolvedValue([]);
    const context = await gather(FINAL_KEY(2));
    expect(context.phase).toBeNull();
    expect(context.files.phasePlan).toBeNull();
  });

  it('a phase run still reads its phase plan', async () => {
    vi.spyOn(getActivityRecordRepository(), 'listForChangeRequest').mockResolvedValue([]);
    const phase = await getPhaseService().create({
      changeRequestId: crId,
      phaseNumber: 2,
      phaseName: 'Phase two',
    });
    const context = await gather(PHASE_GATE_KEY(2, 2), phase.id);
    expect(context.files.phasePlan).toBe('# Phase 2 plan\n');
  });

  it('“Your previous work” names phase 2’s delivery, with the failed entry’s phase-1 file in bounds', async () => {
    const records = [...history(), finalRun(2)].map((record) => ({
      ...record,
      changeRequestId: crId,
    }));
    vi.spyOn(getActivityRecordRepository(), 'listForChangeRequest').mockResolvedValue(records);
    const context = await gather(FINAL_KEY(2));
    expect(context.reviseBrief).toContain('record `p2-r2`');
    expect(context.reviseBrief).toContain('Parts the failed entries name (in bounds): `src/p1.ts`');
    expect(context.reviseBrief).toContain('Parts of your previous work: `src/p2.ts`, `src/p2b.ts`');
  });
});
