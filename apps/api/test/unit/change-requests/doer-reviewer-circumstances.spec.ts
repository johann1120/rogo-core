// Completion-policy Phase 5.4 one-line/readme, verifier invocation, retained recovery and
// contradictory-evidence rows run in ./doer-reviewer-one-line-completion.spec.ts on the same contracts.
// Phase6.3 typed failed-list/correction/person/environment routes run through those contracts
// and the real gate in ./completion-routing.spec.ts; final-fix discard proof stays in its suite.
// The doer/reviewer circumstances matrix (_plans/design-review-rework/
// plan-review-on-the-shared-doer-reviewer-base.md, Phase 0, step 0.2): one `it` per row, named by
// its `C#`, for the rows this layer reaches — C1–C13, C17–C28, C30–C32, C34–C36, C39. The rows the
// workflow alone reaches (restart, redo, retry, the recorded histories) are the sim's (0.3).
//
// Every row runs the REAL level contracts. A doer's or a reviewer's run goes through the real
// engine on its real contract with the Null host's canned submission (`LevelWorld`,
// `_helpers/doer-reviewer-world.ts`); a gate is driven by `runGateCycle` (the harness
// `doer-reviewer-fixture-gate.spec.ts` uses) over the rows today's tables build; every obligation
// ledger is the ledger module's own (`obligationLedgerFor`, through each doer's
// `answersObligations`). Where a row is reached below the gate — the accepted-delivery capture and
// its exact read (`captureAcceptedDesignDeliveries`, `exactDesignDelivery`), the run-level read
// every preparation goes through (`priorOutputsOfRun`), a contract's gate context, the routing
// projection — the comment on the row says which real function it drives.
//
// A row that holds on today's code is an `it`. A row that does not is an expected failure
// (`it.fails`) naming the phase that fixes it; that phase turns it into an `it`. Where the target
// API does not exist yet, the row asserts the target behaviour through today's seams, so it fails
// today for the behaviour's absence and passes once the phase lands — the phase that adds the new
// input or part adapts the row's setup to it, never its assertion.

/* eslint-disable security/detect-non-literal-fs-filename -- temporary worktrees under the OS tmpdir */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PlanFile, SubmitFileChangesInput, UpstreamConformance } from '@rogo/api-schemas';
import {
  deliveryLayoutOf,
  flatLegacyView,
  isDeliveryLayout,
  readDoerDelivery,
  readReviewerVerdict,
  submitFileChangesSchema,
} from '@rogo/api-schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { renderCodeReviewBrief } from '../../../src/change-requests/core/activities/code-review/brief.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import { detailedDesignLevel } from '../../../src/change-requests/core/activities/detailed-design/level.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import { developerLevel } from '../../../src/change-requests/core/activities/developer/level.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import { plannerLevel } from '../../../src/change-requests/core/activities/release-plan/level.js';
import { architectLevel } from '../../../src/change-requests/core/activities/solution-design/level.js';
import { resultFilesFor } from '../../../src/change-requests/core/deliverables/produce.js';
import { getDeliverableSpec } from '../../../src/change-requests/core/deliverables/roster.js';
import { gateRowConfigOf } from '../../../src/change-requests/core/doer-reviewer/gate-rows.js';
import type { LevelDefinition } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import type { ActivityOutput } from '../../../src/change-requests/core/domain/activity-output.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  ASSURANCE_LEVEL_KEY,
  ASSURANCE_PINNED_KEY,
  hoistedAssuranceLevel,
  resolveAssurance,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import type { CorrectionDelivery } from '../../../src/change-requests/core/domain/design-correction.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { projectStepOutput } from '../../../src/change-requests/core/domain/step-output-projection.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { parseStepTable } from '../../../src/change-requests/core/pipeline/parse-step.js';
import type { StepTableRow } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { registerPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { captureAcceptedDesignDeliveries } from '../../../src/change-requests/core/review-protocol/capture-design-deliveries.js';
import {
  asVersion1Batch,
  type EscapedDesignEntry,
  planDesignCorrection,
} from '../../../src/change-requests/core/review-protocol/design-correction.js';
import { decodeDesignCorrectionBatch } from '../../../src/change-requests/core/review-protocol/design-correction-evidence.js';
import {
  collectPriorOutputForRun,
  priorOutputsOfRun,
  runFactsOf,
} from '../../../src/change-requests/core/review-protocol/engine-ports.js';
import { exactDesignDelivery } from '../../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import type {
  FailedEntry,
  RoundVerdict,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import {
  settledCandidatesOf,
  settledReadsOf,
  settledUpstreamOf,
} from '../../../src/change-requests/core/review-protocol/settled-upstream.js';
import { runUpstreamOf } from '../../../src/change-requests/core/review-protocol/upstream-reads.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';
import { outputOf } from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { designChangeAsked } from '../../../src/change-requests/infrastructure/agents/execution/final-fix-commit.js';
import { readSpecManifest } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import type { ExecuteActivityFnResult } from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import type {
  ExecuteFn,
  GateConvergenceDeps,
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import {
  isListFile,
  isPolicyFile,
  LIST_FIXTURE,
  policyFixturePath,
} from '../../_helpers/code-map-baseline.js';
import { detailedDesignPayload } from '../../_helpers/detailed-design-record.js';
import {
  LEVELS_DOCUMENT,
  LevelWorld,
  profileOf,
  type RunOptions,
  type RunResult,
  WORLD_CR,
} from '../../_helpers/doer-reviewer-world.js';
import { finalReviewGate } from '../../_helpers/final-review-gate.js';
import { fixtureLevel } from '../../_helpers/fixture-level/level.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
import {
  answeredLedger,
  detailGateContext,
  detailOutput,
  detailPrior,
  gateRecord,
  PRODUCER,
  RECORD,
  REVIEW_CONTRACT_ID,
  REVIEWER,
  recorded,
  STEP as STEP14,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';
import { readFixtureJson } from '../../fixtures/behaviour-baseline/pinned.js';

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
  planner: 'default-cr-7--release_planner/cycle-1',
  planReview: (cycle = 1, level = 2) =>
    `default-cr-8--plan_review_l${String(level)}/cycle-${String(cycle)}`,
} as const;

// The frozen opening each design producer's accepted delivery is owned by.
const OPENING: Record<string, string> = {
  solution_architect: 'cr/default-cr-2',
  detailed_design: 'cr/default-cr-4',
  release_planner: 'cr/default-cr-7',
};

interface Designed {
  world: LevelWorld;
  architect: RunResult;
  detail: RunResult | null;
  planner: RunResult;
}

// A change request designed and planned through the real contracts: the intake, the design
// triage at `depth`, the architect approved at its gate, the detailed design approved at its own
// (skipped at `minimal`), and the plan delivered.
async function designed(depth: 'full' | 'minimal' = 'full'): Promise<Designed> {
  const world = LevelWorld.open();
  world.intake();
  await world.run('design_triage', { stepKey: STEP.triage, scenario: depth });
  const architect = await world.run('solution_architect', {
    stepKey: STEP.architect,
    scenario: depth,
  });
  await world.run('design_review_l2', { stepKey: STEP.designReview(), assuranceLevel: 2 });
  let detail: RunResult | null = null;
  if (depth === 'full') {
    detail = await world.run('detailed_design', { stepKey: STEP.detail });
    await world.run('detailed_design_review_l2', {
      stepKey: STEP.detailReview(),
      assuranceLevel: 2,
    });
  }
  const planner = await world.run('release_planner', {
    stepKey: STEP.planner,
    ...(depth === 'minimal' && { stepParameters: { detailedDesign: 'skipped' } }),
  });
  for (const run of [architect, detail, planner])
    if (run !== null && !run.delivered) throw new Error(`${run.id} was refused: ${run.message}`);
  return { world, architect, detail, planner };
}

function capturePorts(world: LevelWorld) {
  return {
    changeRequests: new FakeChangeRequestService(world.store),
    activityRecords: new FakeActivityRecordRepository(world.store),
  };
}

// What the workflow captures before a plan reviewer runs (`reviewedDesignDeliveries` →
// `captureAcceptedDesignDeliveries`): each design producer's accepted record, by the id CR state
// accepted, with its payload and ledger digests.
async function accepted(world: LevelWorld, records: readonly RunResult[]) {
  return captureAcceptedDesignDeliveries(
    {
      changeRequestId: WORLD_CR,
      definitionHash: world.frozenHash(),
      deliveries: records.map((run) => ({
        stepKey: OPENING[run.record.activityType] ?? '',
        activityType: run.record.activityType,
        recordId: run.id,
      })),
    },
    capturePorts(world),
  );
}

async function capturedOrThrow(world: LevelWorld, records: readonly RunResult[]) {
  const captured = await accepted(world, records);
  if (!captured.ok) throw new Error(`capture refused: ${captured.reason}`);
  return captured.deliveries;
}

// A newer successful record of the same producer that CR state did not accept — the output a
// recency read would pick (`latestOutput`).
function competing(
  world: LevelWorld,
  run: RunResult,
  edit: (payload: Record<string, unknown>) => Record<string, unknown>,
): string {
  const output = run.record.outputData ?? {};
  return world.put({
    id: `newer-${run.record.activityType}`,
    activityType: run.record.activityType,
    inputData: { stepKey: `${run.record.inputData?.['stepKey'] as string}-competing` },
    outputData: { ...output, payload: edit(output['payload'] as Record<string, unknown>) },
  });
}

// The levels document with its stage tags taken off: its items as they read before they were
// tagged, same ids and text.
const UNTAGGED_DOCUMENT = {
  ...LEVELS_DOCUMENT,
  body: LEVELS_DOCUMENT.body.replaceAll(/\[(?:architect|design)\] /g, ''),
};

const TEMPTING = 'Tempting newer output';
const temptingDesign = (payload: Record<string, unknown>) => ({ ...payload, goals: [TEMPTING] });
const temptingDetail = (payload: Record<string, unknown>) => ({ ...payload, summary: [TEMPTING] });

function payloadOf(output: Record<string, unknown> | undefined): unknown {
  return output?.['payload'];
}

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

// The reviewers a level's gate runs at an assurance level, as its declaration names them.
function reviewersAt(level: LevelDefinition, assurance: 1 | 2 | 3): readonly string[] {
  if (assurance === 1) return level.reviewers[1];
  if (assurance === 2) return level.reviewers[2];
  return level.reviewers[3];
}

// The record ids a reviewer's dispatch was handed as its captured deliveries.
function reviewedIds(call: Dispatch | undefined): string[] | undefined {
  return call?.reviewedDeliveries?.map((ref) => ref.recordId);
}

function byName(a: string, b: string): number {
  return a.localeCompare(b);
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

// A compiled code map's fixture written into a worktree at its repository paths
// (`touched-areas-escalation.baseline.spec.ts` does the same).
const MAP_FIXTURES = fileURLToPath(new URL('../../fixtures/triage-outcome/', import.meta.url));
const SESSIONS_API =
  'apps/api/src/agent-execution/infrastructure/agents/sessions/HostedSessions.ts';

async function materializeMap(root: string, map: string): Promise<void> {
  const source = path.join(MAP_FIXTURES, map);
  const listing = await readFile(path.join(source, 'files.txt'), 'utf8');
  for (const repoPath of listing.split('\n').filter((line) => line !== '')) {
    let content = '';
    if (isListFile(repoPath)) content = await readFile(path.join(source, LIST_FIXTURE), 'utf8');
    else if (isPolicyFile(repoPath))
      content = await readFile(path.join(source, policyFixturePath(repoPath)), 'utf8');
    writeFile(root, repoPath, content);
  }
}

let world: LevelWorld | null = null;
afterEach(() => {
  world?.close();
  world = null;
});

// ── upstream: what a reviewer reads of the levels above ─────────────────────────────────────

describe('a level reads its upstream', () => {
  // Below the gate: the capture of the accepted openings, the real plan reviewer through the
  // engine, and the run-level read every preparation of that run goes through (`priorOutputsOfRun`).
  it('C1: full depth — the plan reviewer reads both designs’ accepted records', async () => {
    const run = await designed('full');
    world = run.world;
    const detail = run.detail;
    if (detail === null) throw new Error('full depth runs the detailed design');
    competing(world, run.architect, temptingDesign);
    competing(world, detail, temptingDetail);
    const refs = await capturedOrThrow(world, [run.architect, detail]);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
    });
    expect(review.delivered).toBe(true);
    const read = await priorOutputsOfRun(WORLD_CR, review.id, {});
    expect(payloadOf(read['solution_architect'])).toEqual(
      payloadOf(run.architect.record.outputData ?? {}),
    );
    expect(payloadOf(read['detailed_design'])).toEqual(payloadOf(detail.record.outputData ?? {}));
    expect(JSON.stringify(read)).not.toContain(TEMPTING);
    // …where a recency read would have picked the newer, unaccepted ones.
    expect(
      JSON.stringify(await world.reader.latestOutput(WORLD_CR, 'solution_architect')),
    ).toContain(TEMPTING);
    // It attested both designs' lists, and the plan's.
    expect(
      Object.keys(
        readReviewerVerdict(review.record.outputData).attestations.attestedLedgers,
      ).toSorted(byName),
    ).toEqual(['detailed_design', 'release_planner', 'solution_architect']);
  });

  // Below the gate: the planner and the plan reviewer through the engine at `minimal`, the
  // detailed design's row skipped (the workflow captures no delivery for a skipped opening).
  it('C2: minimal depth — the planner’s upstream is the architect’s alone, and nothing refuses', async () => {
    const run = await designed('minimal');
    world = run.world;
    expect(run.detail).toBeNull();
    expect(Object.keys(run.planner.priorOutputs)).toContain('solution_architect');
    expect(Object.keys(run.planner.priorOutputs)).not.toContain('detailed_design');
    const refs = await capturedOrThrow(world, [run.architect]);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
    });
    expect(review.delivered ? 'delivered' : review.message).toBe('delivered');
    expect(
      Object.keys(
        readReviewerVerdict(review.record.outputData).attestations.attestedLedgers,
      ).toSorted(byName),
    ).toEqual(['release_planner', 'solution_architect']);
  });

  // Below the gate: a panel's records as the executor writes them (members under `~m<n>` step
  // keys, the consolidator under the step's own), the accepted-delivery capture and the recency
  // reader every prior output goes through.
  it('C4: a delivery by a panel — the consolidator’s record is read, a member’s never', async () => {
    const run = await designed('full');
    world = run.world;
    const output = run.architect.record.outputData ?? {};
    const members = ['m1', 'm2'].map((key) =>
      world?.put({
        id: `member-${key}`,
        activityType: 'solution_architect',
        inputData: {
          stepKey: `default-cr-2--solution_architect~${key}/cycle-1`,
          panel: { role: 'member', key },
        },
        outputData: {
          ...output,
          payload: temptingDesign(output['payload'] as Record<string, unknown>),
        },
      }),
    );
    const consolidator = world.put({
      id: 'consolidator',
      activityType: 'solution_architect',
      inputData: {
        stepKey: STEP.architect,
        panel: { role: 'consolidator', memberRecordIds: members },
      },
      outputData: output,
    });
    const recency = await world.reader.latestOutput(WORLD_CR, 'solution_architect');
    expect(JSON.stringify(recency)).not.toContain(TEMPTING);
    const asConsolidator = { ...run.architect, id: consolidator };
    const refs = await capturedOrThrow(world, [asConsolidator]);
    expect(refs.map((ref) => ref.recordId)).toEqual([consolidator]);
    const member = await accepted(world, [{ ...run.architect, id: 'member-m1' }]);
    expect(member).toMatchObject({ ok: false });
  });

  // Below the gate: the architect's and the detailed design's real ledgers (their items staged
  // `[architect]` / `[design]`, the stage in each saved digest), the capture's exact read and the
  // real plan reviewer that attests them (CR-16's refusal, fixed by Phase 1).
  it('C5: staged obligations on a design ledger pass', async () => {
    const run = await designed('full');
    world = run.world;
    const detail = run.detail;
    if (detail === null) throw new Error('full depth runs the detailed design');
    const ledgers = [run.architect, detail].map(
      (delivery) => readDoerDelivery(delivery.record.outputData).obligations.ledger,
    );
    expect(ledgers).toEqual([
      obligationLedgerFor(profileOf('solution_architect').entries),
      obligationLedgerFor(profileOf('detailed_design').entries),
    ]);
    // Each list holds its stage's item, and its stage tag is in its digest: the same item untagged
    // digests differently.
    const unstaged = obligationLedgerFor([UNTAGGED_DOCUMENT]).obligations;
    const staged = (ledgers[0] as { obligations: { id: string; digest: string }[] }).obligations;
    expect(staged.map((item) => item.id)).toEqual(['check.levels#1', 'check.levels#3']);
    expect(staged[0]?.digest).not.toBe(
      unstaged.find((item) => item.id === 'check.levels#1')?.digest,
    );
    const refs = await capturedOrThrow(world, [run.architect, detail]);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
      scenario: 'dispute',
    });
    expect(review.delivered ? 'delivered' : review.message).toBe('delivered');
  });

  // Below the gate: a record whose ledger the factory built before a digest formula changed — the
  // same document's items before the stage entered their digest — read by the capture and by the
  // real plan reviewer, saved compared with saved.
  it('C6: a record saved before a digest change passes — saved compared with saved', async () => {
    const run = await designed('full');
    world = run.world;
    // The architect's list as the factory built it before the stage was in the digest: the same
    // two items, untagged.
    const before = obligationLedgerFor([
      {
        ...UNTAGGED_DOCUMENT,
        body: UNTAGGED_DOCUMENT.body.replace(/\n2\. .*\n/, '\n'),
      },
    ]);
    const today = obligationLedgerFor(profileOf('solution_architect').entries);
    expect(before.obligations.map((item) => item.id)).toEqual(
      today.obligations.map((item) => item.id),
    );
    expect(before.digest).not.toBe(today.digest);
    const saved = world.record(run.architect.id);
    // Saved in the record's own layout: its `obligations` part holds the list.
    const savedOutput = saved.outputData ?? {};
    world.store.activityRecords.set(saved.id, {
      ...saved,
      outputData: {
        ...savedOutput,
        obligations: { ...(savedOutput['obligations'] as object), ledger: before },
      },
    });
    const refs = await capturedOrThrow(world, [run.architect, run.detail ?? run.architect]);
    expect(refs[0]?.ledgerDigest).toBe(before.digest);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
    });
    expect(review.delivered ? 'delivered' : review.message).toBe('delivered');
  });

  // Below the gate: an architect delivered no documents, so its record carries no ledger; the
  // capture, its exact read and the real plan reviewer.
  it('C7: a delivery with no obligation ledger passes', async () => {
    world = LevelWorld.open();
    world.intake();
    await world.run('design_triage', { stepKey: STEP.triage, scenario: 'minimal' });
    const architect = await world.run('solution_architect', {
      stepKey: STEP.architect,
      scenario: 'minimal',
      documents: null,
    });
    expect(architect.record.outputData).not.toHaveProperty('obligationLedger');
    await world.run('release_planner', {
      stepKey: STEP.planner,
      stepParameters: { detailedDesign: 'skipped' },
    });
    const refs = await capturedOrThrow(world, [architect]);
    const [ref] = refs;
    if (ref === undefined) throw new Error('the capture names the architect');
    expect(ref.ledgerDigest).toBeNull();
    expect(
      exactDesignDelivery(ref, {
        changeRequestId: WORLD_CR,
        definition: world.definition(),
        records: [...world.store.activityRecords.values()],
      }).record.id,
    ).toBe(architect.id);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
    });
    expect(review.delivered ? 'delivered' : review.message).toBe('delivered');
  });

  // Below the gate: the capture of an accepted identity that is missing, failed or another CR's.
  // It refuses, and since Phase 3 (upstream by id) its reason names the record, so the person
  // reading the park can tell which.
  it('C17: an upstream record missing, failed or from another CR refuses, naming the record', async () => {
    const run = await designed('full');
    world = run.world;
    const saved = world.record(run.architect.id);
    const cases: [string, Partial<ActivityRecordRow> | null][] = [
      ['missing', null],
      ['failed', { status: 'failed' }],
      ['foreign', { changeRequestId: 'cr-other' }],
    ];
    const reasons: [string, string | null][] = [];
    for (const [name, change] of cases) {
      if (change === null) world.store.activityRecords.delete(saved.id);
      else world.store.activityRecords.set(saved.id, { ...saved, ...change });
      const captured = await accepted(world, [run.architect]);
      reasons.push([name, captured.ok ? null : captured.reason]);
      // The same record named as a planner's upstream by id: the run's read of it refuses too.
      const planner = await world
        .run('release_planner', {
          stepKey: STEP.planner,
          upstream: [{ level: architectLevel.id, recordId: saved.id }],
        })
        .then(
          (result) => (result.delivered ? null : (result.message ?? '')),
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
      reasons.push([`${name} by id`, planner]);
      world.store.activityRecords.set(saved.id, saved);
    }
    // Each refuses…
    expect(reasons.filter(([, reason]) => reason === null)).toEqual([]);
    // …naming the record (Phase 3).
    for (const [name, reason] of reasons) expect(reason, name).toContain(saved.id);
  });

  // An old-shape activity input — `reviewedDeliveries`, which an unpatched workflow still sends —
  // with a newer competing output present, through the three preparations of a run: headless (the
  // engine, `world.run`), hosted (`priorOutputsOfRun`, the hosted session's read) and the
  // committed file (`runFactsOf` + `priorOutputsOfRun` + `collectPriorOutputForRun`, the calls
  // `finalizeContractOutput` makes). Each reads the captured ids, and the run's ownership of its
  // persisted references is checked.
  it('C39: an old-shape input carrying reviewedDeliveries reads the captured ids, ownership checked', async () => {
    world = LevelWorld.open();
    world.intake();
    await world.run('design_triage', { stepKey: STEP.triage });
    const architect = await world.run('solution_architect', { stepKey: STEP.architect });
    await world.run('design_review_l2', { stepKey: STEP.designReview(), assuranceLevel: 2 });
    const detail = await world.run('detailed_design', { stepKey: STEP.detail });
    // The plan answers no list, so the canned dispute falls on the architect's first must.
    await world.run('release_planner', { stepKey: STEP.planner, documents: null });
    competing(world, architect, temptingDesign);
    const refs = await capturedOrThrow(world, [architect, detail]);
    // Headless: the engine judges the run against the captured records.
    const headless = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
      scenario: 'dispute',
    });
    expect(headless.delivered ? 'delivered' : headless.message).toBe('delivered');
    expect(headless.record.outputData?.['failedList']).toEqual([
      expect.objectContaining({ producer: 'solution_architect', deliveryRecordId: architect.id }),
    ]);
    // Hosted: the run's persisted input, read back.
    const hosted = await priorOutputsOfRun(WORLD_CR, headless.id, {});
    expect(payloadOf(hosted['solution_architect'])).toEqual(
      payloadOf(architect.record.outputData ?? {}),
    );
    // The committed file: the finalizer's run facts and its prior outputs.
    const facts = await runFactsOf(WORLD_CR, headless.id);
    expect(facts.reviewedDeliveries).toEqual(refs);
    const committed = await priorOutputsOfRun(WORLD_CR, headless.id, {});
    for (const directive of contextRequirementsSchema.parse(
      activityTypeDefinition('plan_review_l2')?.contextRequirements ?? [],
    ))
      if (directive.kind === 'prior_output')
        await collectPriorOutputForRun(
          committed,
          directive,
          'plan_review_l2',
          WORLD_CR,
          facts.upstreamReads,
        );
    expect(JSON.stringify(committed['solution_architect'])).not.toContain(TEMPTING);
    expect(payloadOf(committed['solution_architect'])).toEqual(
      payloadOf(architect.record.outputData ?? {}),
    );
    // Ownership: a run whose persisted references are not the ones it is handed is refused, and so
    // is a reference to another change request's record.
    const own = world.record(headless.id);
    world.store.activityRecords.set(own.id, {
      ...own,
      inputData: {
        ...own.inputData,
        reviewedDeliveries: [{ ...refs[0], recordId: 'newer-solution_architect' }],
      },
    });
    await expect(priorOutputsOfRun(WORLD_CR, headless.id, {})).rejects.toThrow(
      /Design correction unavailable/,
    );
    world.store.activityRecords.set(own.id, own);
    const foreign = world.record(architect.id);
    world.store.activityRecords.set(foreign.id, { ...foreign, changeRequestId: 'cr-other' });
    await expect(priorOutputsOfRun(WORLD_CR, headless.id, {})).rejects.toThrow(
      /missing, foreign, or unsuccessful/,
    );
  });
});

// ── the gate: who reviews, approve, send back, exhaust ──────────────────────────────────────

const PHASE = 'phase-1';

const LOCAL_VERIFICATION_PASSED = {
  shape: 'system_result',
  summary: 'verification passed',
  decision: 'approved',
  comments: '',
  checks: [],
};

// A change request built through the real contracts up to its first phase's delivery: designed,
// planned, and the developer's phase-1 delivery recorded in its phase.
async function built(): Promise<Designed & { developer: RunResult }> {
  const run = await designed('full');
  run.world.store.implementationPhases.set(PHASE, {
    id: PHASE,
    changeRequestId: WORLD_CR,
    phaseNumber: 1,
  } as never);
  const developer = await run.world.run('developer', {
    stepKey: `phase:${PHASE}/default-phase-1--developer/cycle-1`,
    phaseId: PHASE,
    planPhaseId: 'P1',
  });
  if (!developer.delivered) throw new Error(`the developer was refused: ${developer.message}`);
  return { ...run, developer };
}

describe('the gate', () => {
  // Through `runGateCycle`: each level's gate row as today's tables build it, at each assurance
  // level, every reviewer a real run of its contract.
  it('C3: assurance L1, L2, L3 at every level — each level’s reviewer, on the same contract', async () => {
    const run = await built();
    world = run.world;
    const levels = world;
    for (const level of LEVELS) {
      const phase = level.doer === 'developer';
      const step = gateOf(phase ? 'phase' : 'cr', level.doer);
      const contracts = new Set<string>();
      for (const assurance of [1, 2, 3] as const) {
        const gate = gateWorld(world, step, {
          ...(phase && { phaseId: PHASE, planPhaseId: 'P1' }),
          system: (type) => (type === 'local_verification' ? LOCAL_VERIFICATION_PASSED : null),
          ...(level.doer === 'release_planner' && {
            reviewed: async () =>
              capturedOrThrow(levels, [run.architect, run.detail ?? run.architect]),
          }),
        });
        const result = await runGate(
          gateState({ assurance, ...(phase && { phaseId: PHASE }) }),
          step,
          gate,
        );
        const reviewers = gate.dispatched
          .map((call) => call.activityType)
          .filter((type) => type !== 'local_verification');
        expect(reviewers, `${level.id} at L${String(assurance)}`).toEqual(
          reviewersAt(level, assurance),
        );
        expect(result.status, `${level.id} at L${String(assurance)}`).toBe('success');
        for (const reviewer of reviewers)
          contracts.add(activityTypeDefinition(reviewer)?.structuredContract ?? '');
      }
      expect([...contracts], level.id).toHaveLength(1);
    }
  });

  // Through `runGateCycle`: the design gate, its L2 reviewer approving round 1.
  it('C8: approve on round 1 — the gate passes and the next step starts', async () => {
    const run = await designed('full');
    world = run.world;
    const step = gateOf('cr', 'solution_architect');
    const gate = gateWorld(world, step);
    const result = await runGate(gateState({ assurance: 2 }), step, gate);
    expect(result.status).toBe('success');
    expect(result.errorMessage).toBeUndefined();
    expect(gate.dispatched.map((call) => call.activityType)).toEqual(['design_review_l2']);
    // The table moves on to the row after it (no explicit jump): the detailed design's opening.
    expect(step.nextStepIndex).toBeNull();
    const next = buildDefaultDefinition('cr').steps.find(
      (candidate) => candidate.stepIndex === step.stepIndex + 1,
    );
    expect(next?.kind === 'activity' ? next.activityType : null).toBe('detailed_design');
  });

  // Through `runGateCycle`: the plan gate, its reviewer sending back on round 1 (the canned
  // dispute) and approving the revise; before each review the workflow's capture of the accepted
  // design openings, and the run-level read of what each round's reviewer was handed.
  it('C9: send-back, revise, approve — round 2 reads the same upstream ids', async () => {
    const run = await designed('full');
    world = run.world;
    const detail = run.detail;
    if (detail === null) throw new Error('full depth runs the detailed design');
    const levels = world;
    const step = gateOf('cr', 'release_planner');
    const gate = gateWorld(levels, step, {
      scenarioOf: (type) => (type === 'plan_review_l2' ? 'dispute' : 'full'),
      reviewed: async (type) =>
        type === 'plan_review_l2' ? capturedOrThrow(levels, [run.architect, detail]) : undefined,
    });
    const result = await runGate(gateState({ assurance: 2 }), step, gate);
    expect(gate.dispatched.map((call) => call.activityType)).toEqual([
      'plan_review_l2',
      'release_planner',
      'plan_review_l2',
    ]);
    expect(result.status).toBe('success');
    // The revise was handed the round's send-back.
    expect(gate.dispatched[1]?.failedList.length).toBeGreaterThan(0);
    const [first, , second] = gate.dispatched;
    expect(reviewedIds(first)).toEqual([run.architect.id, detail.id]);
    expect(reviewedIds(second)).toEqual(reviewedIds(first));
    const reads = await Promise.all(
      [first, second].map((call) => priorOutputsOfRun(WORLD_CR, call?.recordId ?? '', {})),
    );
    for (const read of reads) {
      expect(payloadOf(read['solution_architect'])).toEqual(
        payloadOf(run.architect.record.outputData ?? {}),
      );
      expect(payloadOf(read['detailed_design'])).toEqual(payloadOf(detail.record.outputData ?? {}));
    }
  });

  // Through `runGateCycle`: the design gate with one round, its reviewer sending back.
  it('C10: send-back to exhaustion — blocks with the gate’s own reason', async () => {
    const run = await designed('full');
    world = run.world;
    const step = gateOf('cr', 'solution_architect', { maxCycles: 1 });
    const gate = gateWorld(world, step, { scenarioOf: () => 'dispute' });
    const result = await runGate(gateState({ assurance: 2 }), step, gate);
    expect(gate.dispatched.map((call) => call.activityType)).toEqual(['design_review_l2']);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toBe(
      'gate review: 1 / 1 exhausted with must-fix comments outstanding',
    );
  });
});

// ── corrections, escapes and frozen definitions ─────────────────────────────────────────────

const ASSURANCE = { level: 2, pinned: false, oneWayDoor: false } as const;

// A plan round's design correction as the workflow plans it (`planDesignCorrection`), from the
// plan reviewers' rejected verdicts and the captured accepted deliveries.
function correctionOf(
  definition: WorkflowDefinitionRow,
  gateStepKey: string,
  rejected: readonly RoundVerdict[],
  deliveries: readonly CorrectionDelivery[],
  escapes: readonly EscapedDesignEntry[] = [],
) {
  return planDesignCorrection({
    definition,
    definitionHash: 'frozen',
    generation: 1,
    gateStepKey,
    cycle: 1,
    rejected,
    deliveries,
    oldPhaseIds: [],
    assurance: ASSURANCE,
    budgets: {},
    ...(escapes.length > 0 && { escapes }),
  });
}

// CR-14's detailed-design gate approving its cycle-1 delivery, its L3 reviewer's confirms stamped
// on what they rest on — the record the plan review's settled-upstream read is given
// (`settled-upstream.spec.ts` drives the same, on more items).
const SIDE_EFFECTS = 'check.side-effects#2';
const ACTOR = 'rule.actor-from-req-actor#1';
const CR14_DOCUMENT =
  '_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md';

function withNarrativeEdit(
  payload: SubmitDetailedDesignInput,
  heading: string,
): SubmitDetailedDesignInput {
  const marker = `### ${heading}\n`;
  const at = payload.narrative.indexOf(marker);
  if (at === -1) throw new Error(`no narrative heading ${heading}`);
  const end = at + marker.length;
  return {
    ...payload,
    narrative: `${payload.narrative.slice(0, end)}\nThe correction's sentence.\n${payload.narrative.slice(end)}`,
  };
}

// Every file a settled item rests on, as it reads at CR-14's base (nothing moved in the code).
function baseDigestsOf(paths: readonly string[]): Map<string, string | null> {
  return new Map(paths.map((file) => [file, fileDigestOf(`${file} at CR-14's base`)]));
}

async function settledAtPlanReview(
  now: (approved: SubmitDetailedDesignInput) => SubmitDetailedDesignInput,
) {
  const approved = storedDetail(recorded('detailed_design.cycle-1'));
  const ledger = await answeredLedger(approved);
  const rows = (
    recorded('detailed_design_review_l3.cycle-1')['upstreamConformance'] as UpstreamConformance[]
  ).filter((row) => row.obligationId === SIDE_EFFECTS || row.obligationId === ACTOR);
  const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
    SubmitDetailedDesignInput,
    unknown
  >;
  const attestationOf = (payload: SubmitDetailedDesignInput): AttestationGateContext => ({
    producers: producersOf({ [PRODUCER]: { ...detailPrior(payload, ledger), outOfBounds: [] } }),
    pathExists: null,
  });
  const sources = {
    reviewed: {
      recordId: RECORD.detail1,
      activityType: PRODUCER,
      payload: approved,
      adapter,
      documents: [CR14_DOCUMENT],
    },
  };
  const atReview = attestationOf(approved);
  const stamped = withRecheckStamps(
    {
      contractId: REVIEW_CONTRACT_ID,
      decision: 'approved',
      payload: { ...recorded('detailed_design_review_l3.cycle-1'), verdict: 'approve' },
      upstreamConformance: rows,
      attestedLedgers: { [PRODUCER]: ledger.digest },
    } as never,
    atReview,
    baseDigestsOf(recheckReadsOf(rows, atReview, sources)),
    sources,
  );
  const records = [
    gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP14.detail1 },
      { ...detailOutput(approved, ledger), documents: [CR14_DOCUMENT] },
    ),
    gateRecord(RECORD.review1, REVIEWER, { stepKey: STEP14.review1 }, stamped),
  ];
  const shown = now(approved);
  const attestation = attestationOf(shown);
  const candidates = settledCandidatesOf({
    stepKey: 'default-cr-8--plan_review_l1/cycle-1',
    activityType: 'plan_review_l1',
    records,
    lookup: protocolContractLookup,
    producers: attestation.producers,
  });
  const upstream = candidates.upstream.map((gate) => ({
    ...gate,
    reviewed: { ...gate.reviewed, payload: shown },
  }));
  return settledUpstreamOf(
    { upstream },
    attestation,
    baseDigestsOf(settledReadsOf(candidates)),
  ).map((item) => item.obligationId);
}

describe('corrections and frozen definitions', () => {
  // Below the gate: the plan reviewer's dispute of a design item (the real reviewer through the
  // engine), the correction the workflow plans from it (`planDesignCorrection`), the corrected
  // delivery accepted, and the re-review's read (`priorOutputsOfRun`); then the settled-upstream
  // read (`settledCandidatesOf`, `settledUpstreamOf`) on CR-14's recorded detailed-design gate.
  it('C11: a disputed design item, its correction, the re-review — the corrected record is read; only what moved is re-judged', async () => {
    world = LevelWorld.open();
    world.intake();
    await world.run('design_triage', { stepKey: STEP.triage });
    const architect = await world.run('solution_architect', {
      stepKey: STEP.architect,
      documents: null,
    });
    const detail = await world.run('detailed_design', { stepKey: STEP.detail });
    await world.run('release_planner', { stepKey: STEP.planner, documents: null });
    const refs = await capturedOrThrow(world, [detail, architect]);
    const review = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(),
      assuranceLevel: 2,
      reviewedDeliveries: refs,
      scenario: 'dispute',
    });
    const batch = correctionOf(
      buildDefaultDefinition('cr'),
      'cr/default-cr-8',
      [{ validator: 'plan_review_l2', recordId: review.id, outputData: review.record.outputData }],
      refs,
    );
    expect(batch?.targets.map((target) => [target.activityType, target.base.recordId])).toEqual([
      ['detailed_design', detail.id],
    ]);
    // The correction delivers a new record of the detailed design, its review approving it.
    const before = detail.record.outputData ?? {};
    const corrected = world.put({
      id: 'corrected-detail',
      activityType: 'detailed_design',
      inputData: { stepKey: STEP.detailRevise(2), failedList: batch?.originalFailedList ?? [] },
      outputData: {
        ...before,
        payload: { ...(before['payload'] as Record<string, unknown>), summary: ['Corrected.'] },
      },
    });
    const reRefs = await capturedOrThrow(world, [{ ...detail, id: corrected }, architect]);
    const reReview = await world.run('plan_review_l2', {
      stepKey: STEP.planReview(2),
      cycle: 2,
      assuranceLevel: 2,
      reviewedDeliveries: reRefs,
      scenario: 'dispute',
    });
    expect(reReview.delivered ? 'delivered' : reReview.message).toBe('delivered');
    const read = await priorOutputsOfRun(WORLD_CR, reReview.id, {});
    expect(read['detailed_design']?.['payload']).toMatchObject({ summary: ['Corrected.'] });
    // What the approved gate settled is not judged again unless what it rests on moved.
    expect((await settledAtPlanReview((approved) => approved)).toSorted(byName)).toEqual(
      [SIDE_EFFECTS, ACTOR].toSorted(byName),
    );
    expect(
      await settledAtPlanReview((approved) => withNarrativeEdit(approved, 'Side effects')),
    ).toEqual([ACTOR]);
  });

  // Below the gate: the correction routing (`planDesignCorrection`) on a definition whose plan-like
  // gate belongs to a level declared by its declaration alone — the fixture level, whose parent
  // is the architect (`_helpers/fixture-level/level.ts`), its gate row built by `gateRowConfigOf`
  // as every level's is. An escape the architect's design gate recorded is outstanding when the
  // fixture's gate runs. Today the routing names its producers (`DESIGN_PRODUCERS`,
  // `'release_planner'`) and routes nothing for a level it does not name. Phase 5 builds the batch
  // from the declarations carried on the row: the fixture level, plan-like, declares that its gate
  // routes design corrections (`routesDesignCorrections`, as the planner's level does), and its
  // row carries its upstream — the architect's doer — from its parent.
  it('C12: an escape at a design gate, routed at the next level’s review — the batch from the declarations, not names', () => {
    const planLike: LevelDefinition = { ...fixtureLevel, routesDesignCorrections: true };
    const rows: StepTableRow[] = [
      { stepIndex: 1, kind: 'activity', activityType: architectLevel.doer, config: {} },
      {
        stepIndex: 2,
        kind: 'gate_cycle',
        config: gateRowConfigOf(architectLevel, LEVELS, {
          max_cycles: 3,
          on_block: 'notify_human',
          on_exhausted: 'block',
          label: 'Design review',
        }),
      },
      { stepIndex: 3, kind: 'activity', activityType: fixtureLevel.doer, config: {} },
      {
        stepIndex: 4,
        kind: 'gate_cycle',
        config: gateRowConfigOf(planLike, LEVELS, {
          max_cycles: 3,
          on_block: 'notify_human',
          on_exhausted: 'block',
          label: 'Fixture review',
        }),
      },
    ];
    const definition: WorkflowDefinitionRow = {
      ...buildDefaultDefinition('cr'),
      steps: parseStepTable(rows, (index) => `levels-${String(index)}`),
    };
    const base: CorrectionDelivery = {
      stepKey: 'cr/levels-1',
      activityType: architectLevel.doer,
      recordId: 'architect-accepted',
      payloadDigest: 'payload-digest',
      ledgerDigest: 'ledger-digest',
    };
    const escaped: EscapedDesignEntry = {
      reviewRecordId: 'design-review-1',
      entry: {
        source: 'reviewer',
        reviewer: architectLevel.reviewers[2][0] ?? '',
        producer: architectLevel.doer,
        obligationId: 'check.levels#1',
        ledgerDigest: 'ledger-digest',
        deliveryRecordId: 'architect-accepted',
        reason: 'The boundary is not named.',
        toHold: 'The design names the boundary.',
        anchor: 'design#approach',
        findingId: 'f1',
      },
    };
    const batch = correctionOf(definition, 'cr/levels-4', [], [base], [escaped]);
    expect(
      batch?.targets.map((target) => [target.activityType, target.stepKey, target.reviewGateKey]),
    ).toEqual([[architectLevel.doer, 'cr/levels-1', 'cr/levels-2']]);
  });

  // Through `runGateCycle`: a definition as a change request froze it (its JSON as stored, read
  // back), its design and plan gates run with real reviewers — the same dispatch and outcome as
  // the live table's.
  it('C13: a definition frozen before this change runs as today', async () => {
    const run = await designed('full');
    world = run.world;
    const levels = world;
    // What the change request's row holds is plain data; it is read back as a copy of it.
    const frozen = structuredClone(buildDefaultDefinition('cr'));
    const detail = run.detail ?? run.architect;
    for (const producer of ['solution_architect', 'release_planner']) {
      const live = gateOf('cr', producer);
      const stored = frozen.steps.find(
        (step): step is GateStep => step.kind === 'gate_cycle' && step.id === live.id,
      );
      if (stored === undefined) throw new Error(`the frozen table has no ${producer} gate`);
      expect(stored).toEqual(live);
      const options = {
        reviewed: async (type: string) =>
          type.startsWith('plan_review')
            ? capturedOrThrow(levels, [run.architect, detail])
            : undefined,
      };
      const viaFrozen = gateWorld(levels, stored, options);
      const viaLive = gateWorld(levels, live, options);
      const frozenResult = await runGate(gateState({ assurance: 2 }), stored, viaFrozen);
      const liveResult = await runGate(gateState({ assurance: 2 }), live, viaLive);
      expect(frozenResult.status).toBe(liveResult.status);
      expect(viaFrozen.dispatched.map((call) => call.activityType)).toEqual(
        viaLive.dispatched.map((call) => call.activityType),
      );
    }
  });
});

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

const DEVELOPER_STEP = `phase:${LAST}/default-phase-1--developer/cycle-1`;
const CODE_REVIEW_STEP = `phase:${LAST}/default-phase-2--code_review_l2/cycle-1`;

async function developed(
  levels: LevelWorld,
  payload: SubmitFileChangesInput,
  told: Pick<RunOptions, 'upstream'> = {},
): Promise<RunResult> {
  const run = await levels.run('developer', {
    stepKey: DEVELOPER_STEP,
    phaseId: LAST,
    planPhaseId: 'P2',
    payload,
    documents: null,
    ...told,
  });
  if (!run.delivered) throw new Error(`the developer was refused: ${run.message}`);
  return run;
}

async function codeReviewed(
  levels: LevelWorld,
  told: Pick<RunOptions, 'upstream' | 'reviewed'> = {},
): Promise<RunResult> {
  return levels.run('code_review_l2', {
    stepKey: CODE_REVIEW_STEP,
    phaseId: LAST,
    planPhaseId: 'P2',
    assuranceLevel: 2,
    scenario: 'full',
    ...told,
  });
}

// What code review's gate context is built from (`codeReviewContract.buildGateContext`): its
// declared prior outputs as the gatherer collects them, on the tree under review.
async function codeReviewContext(levels: LevelWorld) {
  const priorOutputs: Record<string, Record<string, unknown>> = {};
  for (const directive of contextRequirementsSchema.parse(
    activityTypeDefinition('code_review_l2')?.contextRequirements ?? [],
  ))
    if (directive.kind === 'prior_output')
      await collectPriorOutputForRun(priorOutputs, directive, 'code_review_l2', WORLD_CR);
  return codeReviewContract.buildGateContext({
    worktreePath: levels.worktree,
    crDocsDir: `${levels.worktree}/_rogo/change-requests/CR-1-levels`,
    activityRecordId: 'code-review',
    changeRequestId: WORLD_CR,
    phaseId: LAST,
    planPhaseId: 'P2',
    persister: new FakeArtifactPersister(levels.store),
    priorOutputs,
    stepParameters: { cycle: 1, assuranceLevel: 2 },
  });
}

function savedSpecsCheck(run: RunResult) {
  return recordedChecksIn(run.record.outputData).find(
    (check) => check.checkId === 'code.requirement-specs',
  );
}

describe('the developer and its code review', () => {
  // Completion-policy 1.1, CR-23-shaped contradiction. Honest incomplete work must survive its
  // submit, but an approving reviewer must not approve the same known blocked work. Phase 2.5
  // supplies the typed refusal; Phase 5 extends this identity to the closer and aggregate.
  it('C40 (completion-policy Phase 2): an accepted blocked delivery cannot receive an unqualified approval', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    const payload = delivery([fileChange('README.md', 'modify')]);
    payload.steps = [
      {
        step: 'S1',
        status: 'blocked',
        note: 'The README-only requirement conflicts with unrelated repairs.',
      },
    ];
    const submitted = await developed(world, payload);
    expect(readDoerDelivery(submitted.record.outputData).payload['steps']).toEqual(payload.steps);
    const review = await codeReviewed(world);
    expect(review.delivered).toBe(false);
    expect(review.delivered ? '' : review.message).toContain('plan.step:S1');
    expect(review.delivered ? '' : review.message).toContain('person_correction');
  });

  // Below the gate: the developer through the engine (its spec check recorded on the delivery),
  // then code review's gate context (`buildGateContext`). Since Phase 4 code review is shown the
  // developer's saved result and never re-runs it.
  it('C18: full depth — code review shows the developer’s saved `code.requirement-specs` result', async () => {
    world = atLastPhase('full', [UNIT]);
    const developer = await developed(world, delivery([fileChange('src/schedule.ts', 'modify')]));
    const saved = savedSpecsCheck(developer);
    expect(saved?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'clear' },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
    const run = vi.spyOn(requirementSpecsCheck, 'run');
    try {
      const ctx = await codeReviewContext(world);
      expect(run).not.toHaveBeenCalled();
      expect(ctx.requirementSpecs?.items).toEqual(
        expect.arrayContaining([...(saved?.items ?? [])]),
      );
    } finally {
      run.mockRestore();
    }
  });

  // Below the gate: the developer through the engine and code review through the engine at the
  // plan's last phase, no detailed design having run (`minimal`): the plan steps' `verifies` are
  // the source the developer's record and code review's refusal name. Phase 5 (5.1): the source is
  // the nearest declaring ancestor that ran — the planner's fallback here — named by its level, with
  // no `'detailed_design'` default anywhere.
  it('C19: minimal depth — the verification source is the plan’s `verifies`', async () => {
    world = atLastPhase('minimal', [UNIT]);
    const developer = await developed(world, delivery([fileChange('src/schedule.ts', 'modify')]));
    expect(savedSpecsCheck(developer)?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'clear' },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
    expect(savedSpecsCheck(developer)?.findings).toEqual([
      {
        rule: 'requirement_spec_missing',
        source: 'planner',
        missing: [{ requirementId: 'R2', path: E2E }],
      },
    ]);
    const review = await codeReviewed(world);
    expect(review.delivered).toBe(false);
    expect(review.message).toContain("the plan's steps name");
    expect(review.message).toContain(E2E);
    expect(review.message).not.toContain("the detailed design's verification");
  });

  // Below the gate: the developer's submit (`developerContract.buildGateContext`, then its
  // persisted output, `outputOf`) when the detailed design cannot be read. Before Phase 4 it logged a
  // warning and recorded nothing, so the reviewer read silence; now `not_checked`, with the reason,
  // recorded and shown in code review's brief.
  it('C20: the upstream cannot be read at the developer’s submit — `not_checked` recorded and shown', async () => {
    world = atLastPhase('full', [UNIT]);
    const levels = world;
    registerPriorOutputReader({
      latestOutput: () => Promise.reject(new Error('the detailed design could not be read')),
      latestOutputsPerPhase: () => Promise.resolve([]),
      latestCrLevelOutput: () => Promise.resolve(null),
    });
    try {
      levels.put({
        id: 'developer-run',
        activityType: 'developer',
        phaseId: LAST,
        status: 'running',
        inputData: { stepKey: DEVELOPER_STEP },
      });
      const ctx = await developerContract.buildGateContext({
        worktreePath: levels.worktree,
        crDocsDir: `${levels.worktree}/_rogo/change-requests/CR-1-levels`,
        activityRecordId: 'developer-run',
        changeRequestId: WORLD_CR,
        phaseId: LAST,
        planPhaseId: 'P2',
        persister: new FakeArtifactPersister(levels.store),
        priorOutputs: {},
        stepParameters: { cycle: 1 },
      });
      const payload = delivery([fileChange('src/schedule.ts', 'modify')]);
      const output = outputOf(developerContract, payload, ctx);
      const saved = recordedChecksIn(output).find(
        (check) => check.checkId === 'code.requirement-specs',
      );
      expect(saved?.items).toEqual([expect.objectContaining({ outcome: 'not_checked' })]);
      expect(renderCodeReviewBrief(null, { developer: { ...output } })).toContain('not checked');
    } finally {
      registerPriorOutputReader(levels.reader);
    }
  });

  // Below the gate: a delivery whose every named spec is in the tree and on the manifest; its
  // record and code review's gate context. Since Phase 4 every registered check's result is
  // recorded, clear included, and read — not re-run.
  it('C21: code review on a delivery whose checks were all clear — reads as clear; no re-run', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    const developer = await developed(world, delivery([fileChange('src/schedule.ts', 'modify')]));
    const run = vi.spyOn(requirementSpecsCheck, 'run');
    try {
      const ctx = await codeReviewContext(world);
      expect(ctx.requirementSpecs?.findings ?? []).toEqual([]);
      expect(run).not.toHaveBeenCalled();
      expect(savedSpecsCheck(developer)?.items.map((item) => item.outcome)).toEqual([
        'clear',
        'clear',
      ]);
    } finally {
      run.mockRestore();
    }
  });

  // Below the gate: a design correction delivered a new detailed design record, which CR state
  // accepted; a newer competing record of the detailed design is present. What the developer
  // used of it (its requirement-spec links, `developerContract.buildGateContext`) and what its code
  // review is handed (the gatherer's `collectPriorOutputForRun`). Since Phase 3 every level reads
  // its upstream by the ids CR state accepted: this setup hands both runs the accepted ids (3.1),
  // and both read the corrected record, never the newer one.
  it('C23: code review after a design correction — the corrected design’s accepted id, the same one the developer used', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    const levels = world;
    const original = levels.record('detail');
    const before = original.outputData ?? {};
    const correctedPayload = {
      ...(before['payload'] as Record<string, unknown>),
      summary: ['Corrected.'],
    };
    levels.put({
      id: 'corrected-detail',
      activityType: 'detailed_design',
      inputData: { stepKey: STEP.detailRevise(2) },
      outputData: { ...before, payload: correctedPayload },
    });
    levels.put({
      id: 'newer-detailed_design',
      activityType: 'detailed_design',
      inputData: { stepKey: `${STEP.detailRevise(3)}-competing` },
      outputData: {
        ...before,
        payload: { ...correctedPayload, summary: [TEMPTING], verification: [] },
      },
    });
    // The ids CR state accepted, as the workflow hands them (3.1).
    const accepted = [{ level: detailedDesignLevel.id, recordId: 'corrected-detail' }];
    levels.put({
      id: 'developer-run',
      activityType: 'developer',
      phaseId: LAST,
      status: 'running',
      inputData: { stepKey: DEVELOPER_STEP, upstream: accepted },
    });
    const told = runUpstreamOf(
      { upstream: accepted },
      {
        changeRequestId: WORLD_CR,
        records: [...levels.store.activityRecords.values()],
        definition: levels.definition(),
      },
    );
    const used = await developerContract.buildGateContext({
      worktreePath: levels.worktree,
      crDocsDir: `${levels.worktree}/_rogo/change-requests/CR-1-levels`,
      activityRecordId: 'developer-run',
      changeRequestId: WORLD_CR,
      phaseId: LAST,
      planPhaseId: 'P2',
      persister: new FakeArtifactPersister(levels.store),
      priorOutputs: {},
      stepParameters: { cycle: 1 },
      ...(told !== undefined && { upstream: told.reads }),
    });
    const developer = await developed(levels, delivery([fileChange('src/schedule.ts', 'modify')]), {
      upstream: accepted,
    });
    const review = await codeReviewed(levels, {
      upstream: accepted,
      reviewed: { level: developerLevel.id, recordId: developer.id },
    });
    expect(used.requirementSpecs?.delivery?.links.map((link) => link.requirementId)).toEqual([
      'R1',
      'R2',
    ]);
    expect(payloadOf(review.priorOutputs['detailed_design'])).toEqual(correctedPayload);
  });

  // Below the gate: the developer and code review through the engine. Before Phase 4 the approval
  // was refused on the missing spec from code review's own run of the check; now the same missing
  // paths, from the developer's saved result.
  it('C34: the missing-spec approval refusal — the same missing paths, from the saved result', async () => {
    world = atLastPhase('full', [UNIT]);
    await developed(world, delivery([fileChange('src/schedule.ts', 'modify')]));
    const run = vi.spyOn(requirementSpecsCheck, 'run');
    try {
      const review = await codeReviewed(world);
      expect(review.delivered).toBe(false);
      expect(review.message).toContain('`R2`');
      expect(review.message).toContain(E2E);
      expect(run).not.toHaveBeenCalled();
    } finally {
      run.mockRestore();
    }
  });

  // Below the gate: the developer reports the spec as created, but it is not in the tree. Before
  // Phase 4 its own gate counted a reported path as present and saved nothing; since Phase 4 its
  // gate checks the tree as delivered (a fresh snapshot at the submit, no "reported" union), so its
  // saved result flags the path, and code review refuses naming it from that result (the plan's
  // Phase 4 decision: the "nothing saved" assertion flips).
  it('C35: a spec reported in `fileChanges` but absent from the tree — code review still refuses, naming it', async () => {
    world = atLastPhase('full', [UNIT]);
    const developer = await developed(
      world,
      delivery([fileChange('src/schedule.ts', 'modify'), fileChange(E2E, 'create', true)]),
    );
    expect(savedSpecsCheck(developer)?.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'clear' },
      { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
    ]);
    expect(JSON.stringify(savedSpecsCheck(developer)?.findings)).toContain(E2E);
    const review = await codeReviewed(world);
    expect(review.delivered).toBe(false);
    expect(review.message).toContain('`R2`');
    expect(review.message).toContain(E2E);
  });

  // Below the gate: the tree held the required spec when the developer's run began; the run
  // deletes it and reports nothing of it. The developer's gate checks the tree as delivered, so its
  // saved result flags the spec, and code review refuses from it. Setup (the plan's Phase 4
  // decision): the deletion happens during the developer's run — after its context was built, before
  // its submit — since a tree changed after the delivery is a staleness case (4.3).
  it('C36: an unreported deletion of an existing required spec — refused', async () => {
    world = atLastPhase('full', [UNIT, E2E]);
    const levels = world;
    const build = developerContract.buildGateContext.bind(developerContract);
    const during = vi
      .spyOn(developerContract, 'buildGateContext')
      .mockImplementation(async (input) => {
        const ctx = await build(input);
        rmSync(path.join(levels.worktree, E2E), { force: true });
        return ctx;
      });
    try {
      await developed(world, delivery([fileChange('src/schedule.ts', 'modify')]));
    } finally {
      during.mockRestore();
    }
    const review = await codeReviewed(world);
    expect(review.delivered).toBe(false);
    expect(review.message).toContain('`R2`');
    expect(review.message).toContain(E2E);
  });
});

// ── the final review, the touched-areas escalation ──────────────────────────────────────────

describe('the final review and the touched areas', () => {
  // Through `runGateCycle`: today's final-review row (the merge gate, `default-cr-10`), the
  // repository's checks and the final reviewer on round 1 — its rejection a submission of its own
  // through the engine — the developer's fix at change-request scope, and the approving round 2.
  // The doers answer no list, so the final reviewer owes no attestation.
  it('C24: the final-review gate (`finalFix`) — the same contract, read as a phase run', async () => {
    world = LevelWorld.open();
    const levels = world;
    levels.intake();
    await levels.run('design_triage', { stepKey: STEP.triage });
    await levels.run('solution_architect', { stepKey: STEP.architect, documents: null });
    await levels.run('detailed_design', { stepKey: STEP.detail, documents: null });
    await levels.run('release_planner', { stepKey: STEP.planner, documents: null });
    levels.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: WORLD_CR,
      phaseNumber: 1,
    } as never);
    const phaseRun = await levels.run('developer', {
      stepKey: `phase:${PHASE}/default-phase-1--developer/cycle-1`,
      phaseId: PHASE,
      planPhaseId: 'P1',
      documents: null,
    });
    expect(phaseRun.delivered ? 'delivered' : phaseRun.message).toBe('delivered');
    const step = finalReviewGate();
    const reject = {
      decision: 'rejected',
      comments: ['The README names the old entry point.'],
      issues: [
        {
          severity: 'blocker',
          description: ['The README names the old entry point.'],
          files: ['README.md'],
          toHold: 'The README names the entry point the change adds.',
        },
      ],
      upstreamConformance: [],
    };
    let reviews = 0;
    const gate = gateWorld(levels, step, {
      system: (type) => (type === 'local_verification' ? LOCAL_VERIFICATION_PASSED : null),
    });
    const execute = gate.execute;
    gate.execute = async (input, intent) => {
      if (input.activityType !== 'cr_reviewer' || reviews++ > 0) return execute(input, intent);
      const run = await levels.run('cr_reviewer', {
        stepKey: `${step.id}--cr_reviewer/cycle-1`,
        cycle: 1,
        stepParameters: { ...input.parameters, cycle: 1 },
        payload: reject,
      });
      gate.dispatched.push({
        activityType: 'cr_reviewer',
        cycle: 1,
        recordId: run.id,
        failedList: [],
        priorComments: [],
        reviewedDeliveries: undefined,
      });
      return runResultOf(run);
    };
    const result = await runGate(gateState({ assurance: 2 }), step, gate);
    expect(gate.dispatched.map((call) => call.activityType)).toEqual([
      'local_verification',
      'cr_reviewer',
      'developer',
      'local_verification',
      'cr_reviewer',
    ]);
    expect(result.status).toBe('success');
    const fix = gate.dispatched[2];
    // It was handed the final reviewer's send-back, as a phase's developer is handed its review's.
    expect(fix?.priorComments.join('\n')).toContain('[cr_reviewer] ');
    expect(fix?.priorComments.join('\n')).toContain('README');
    // The fix is the developer's own contract — the phase run's — at change-request scope.
    const fixRecord = levels.record(fix?.recordId ?? '');
    expect(fixRecord.phaseId).toBeNull();
    expect(fixRecord.outputData?.['contractId']).toBe(phaseRun.record.outputData?.['contractId']);
  });

  // Through `runGateCycle`: the phase's code review gate over a developer delivery (through the
  // engine) whose diff touches a `full` folder of a compiled code map (CR-4's areas,
  // `test/fixtures/triage-outcome/cr-4-areas`), the change request at L2.
  it('C28: a phase whose touched areas demand L3 — the L3 reviewer runs', async () => {
    world = LevelWorld.open();
    const levels = world;
    await materializeMap(levels.worktree, 'cr-4-areas');
    levels.intake();
    levels.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: WORLD_CR,
      phaseNumber: 1,
    } as never);
    const developer = await levels.run('developer', {
      stepKey: `phase:${PHASE}/default-phase-1--developer/cycle-1`,
      phaseId: PHASE,
      planPhaseId: 'P1',
      documents: null,
      payload: delivery([fileChange(SESSIONS_API, 'modify')]),
    });
    expect(developer.delivered ? 'delivered' : developer.message).toBe('delivered');
    expect(hoistedAssuranceLevel(developer.record.outputData)).toBe(3);
    const step = gateOf('phase', 'developer');
    const gate = gateWorld(levels, step, {
      phaseId: PHASE,
      planPhaseId: 'P1',
      system: (type) => (type === 'local_verification' ? LOCAL_VERIFICATION_PASSED : null),
    });
    const result = await runGateCycle(
      {
        ...gateState({ phaseId: PHASE }),
        stepResults: new Map([
          [
            1,
            {
              status: 'success',
              activityRecordIds: [developer.id],
              outputData: developer.record.outputData,
            },
          ],
        ]),
        inheritedAssurance: { [ASSURANCE_LEVEL_KEY]: 2, [ASSURANCE_PINNED_KEY]: false },
      },
      step,
      gate.execute,
      () => Promise.resolve(),
      NO_HUMAN,
      PATCHED,
    );
    expect(gate.dispatched.map((call) => call.activityType)).toEqual([
      'local_verification',
      'code_review_l3',
    ]);
    expect(result.status).toBe('success');
  });
});

// ── the record: what every level's delivery and verdict read as ─────────────────────────────

// The contract's parts (the plan's "The contract"): what each side's record is made of.
const DOER_PARTS = ['identity', 'upstream', 'payload', 'forWorkflow', 'run'] as const;
const REVIEWER_PARTS = [
  'identity',
  'reviewed',
  'payload',
  'decision',
  'forWorkflow',
  'run',
] as const;
// The routing facts a doer's record carried as loose top-level keys before Phase 2; the contract
// keeps them under `forWorkflow`. The planner's `phases` (the specs) and the developer's
// `touchedAreas` are no routing facts: the 2.2 decision made them their pair's extension parts —
// top-level keys of their own, declared in `@rogo/api-schemas` — and the planner's routing fact is
// the count, `forWorkflow.plannerPhaseCount`.
const ROUTING_KEYS = [
  'depth',
  'oneWayDoor',
  'plannerPhaseCount',
  'assuranceLevel',
  'assuranceLevelPinned',
  'needsDesignChange',
  'toldParameters',
] as const;

// A record in the contract's delivery layout: the stored output when the contract wrote it so
// (Phase 2.6), else today's flat record moved into it by the reader's one legacy module — the
// submission under `payload`, the routing facts under `forWorkflow`, the system's parts each under
// its own name.
function asDelivery(record: ActivityRecordRow): Record<string, unknown> {
  const output = record.outputData ?? {};
  if (isDeliveryLayout(output)) return output;
  return deliveryLayoutOf(output).layout;
}

// The same record in the flat legacy layout, as a record saved before Phase 2 holds it.
function asLegacy(record: ActivityRecordRow): Record<string, unknown> {
  return flatLegacyView(record.outputData ?? {});
}

// What today's readers answer of a record: the workflow's routing projection, the obligation list
// a reviewer attests, and the checks it is shown.
function readByToday(activityType: string, output: Record<string, unknown>) {
  const [producer] = producersOf({ [activityType]: unwrapPriorOutput(output) });
  return {
    projection: projectStepOutput(output),
    ledger: producer?.ledger ?? null,
    checks: recordedChecksIn(output),
  };
}

async function everyLevelRecorded() {
  const run = await built();
  const detail = run.detail;
  if (detail === null) throw new Error('full depth runs the detailed design');
  const levels = run.world;
  const refs = await capturedOrThrow(levels, [run.architect, detail]);
  const planReview = await levels.run('plan_review_l2', {
    stepKey: STEP.planReview(),
    assuranceLevel: 2,
    reviewedDeliveries: refs,
    scenario: 'dispute',
  });
  const codeReview = await levels.run('code_review_l2', {
    stepKey: `phase:${PHASE}/default-phase-2--code_review_l2/cycle-1`,
    phaseId: PHASE,
    planPhaseId: 'P1',
    assuranceLevel: 2,
    scenario: 'dispute',
  });
  const reviewers = ['design_review_l2', 'detailed_design_review_l2']
    .map((type) =>
      [...levels.store.activityRecords.values()].find((record) => record.activityType === type),
    )
    .filter((record): record is ActivityRecordRow => record !== undefined);
  return {
    run,
    doers: [run.architect.record, detail.record, run.planner.record, run.developer.record],
    reviewers: [...reviewers, planReview.record, codeReview.record],
  };
}

describe('the record', () => {
  // Below the gate: every level's record as today's code saves it, and stored records from before
  // (CR-3's architect and plan, CR-14's detailed design), read by today's readers — the routing
  // projection (`projectStepOutput`), the attested list (`producersOf`) and the shown checks
  // (`recordedChecksIn`) — and the same facts in the contract's delivery shape. Phase 2's one
  // reader reads both alike.
  it('C25: a record of each level saved before Phase 2 reads through the reader unchanged', async () => {
    const { run, doers } = await everyLevelRecorded();
    world = run.world;
    const stored: ActivityRecordRow[] = [
      {
        ...run.architect.record,
        id: 'cr-3-architect',
        outputData: {
          shape: 'structured',
          ...readFixtureJson('prior-outputs/cr-3/solution_architect.json'),
        },
      },
      {
        ...run.planner.record,
        id: 'cr-3-plan',
        outputData: {
          shape: 'structured',
          ...readFixtureJson('release-plan/cr-3-release-plan.json'),
        },
      },
    ];
    for (const record of [...doers, ...stored]) {
      const legacy = readByToday(record.activityType, asLegacy(record));
      expect(legacy.projection, record.id).not.toBeNull();
      expect(readByToday(record.activityType, asDelivery(record)), record.id).toEqual(legacy);
    }
  });

  // Below the gate: every level's final assembled record — what the engine wrote for each doer and
  // each reviewer, not `toOutput` alone. Today it is loose keys. Phase 2: each parses as its side's
  // contract, its parts each under its own name and no routing fact loose.
  it('C26: every level contract’s final assembled record parses with its side’s schema', async () => {
    const { run, doers, reviewers } = await everyLevelRecorded();
    world = run.world;
    expect(doers.map((record) => record.activityType)).toEqual(LEVELS.map((level) => level.doer));
    for (const record of doers) {
      expect(Object.keys(record.outputData ?? {}), record.activityType).toEqual(
        expect.arrayContaining([...DOER_PARTS]),
      );
      expect(
        Object.keys(record.outputData ?? {}).filter((key) =>
          (ROUTING_KEYS as readonly string[]).includes(key),
        ),
        record.activityType,
      ).toEqual([]);
    }
    expect(reviewers).toHaveLength(4);
    for (const record of reviewers)
      expect(Object.keys(record.outputData ?? {}), record.activityType).toEqual(
        expect.arrayContaining([...REVIEWER_PARTS]),
      );
  });

  // Below the gate: the three readers of a delivery's routing facts outside the review — the
  // workflow's level (`resolveAssurance` over `projectStepOutput`, as `state-runtime` folds the
  // step results), the final fix's stop (`designChangeAsked`) and the required verification
  // script's manifest (`readSpecManifest`) — over the developer's records as the real contract
  // writes them, and the same facts in the contract's delivery shape. Phase 2: the same answers.
  it('C27: `resolveAssurance`, the final-fix stop and the verification script — the same answers through the reader', async () => {
    world = atLastPhase('full', [UNIT]);
    const levels = world;
    await materializeMap(levels.worktree, 'cr-4-areas');
    const triage = await levels.run('design_triage', { stepKey: STEP.triage });
    const phaseDelivery = await developed(
      levels,
      submitFileChangesSchema.parse({
        ...delivery([fileChange(SESSIONS_API, 'modify'), fileChange(E2E, 'create', true)]),
        deferredSpecs: [E2E],
      }),
    );
    const fix = await levels.run('developer', {
      stepKey: 'default-cr-10--developer/cycle-2',
      stepParameters: { finalFix: true },
      documents: null,
      payload: {
        ...delivery([fileChange('README.md', 'modify')]),
        steps: [],
        needsDesignChange: 'The entry point is the design’s.',
      },
    });
    expect(fix.delivered ? 'delivered' : fix.message).toBe('delivered');
    const answers = async (shape: (record: ActivityRecordRow) => Record<string, unknown>) => ({
      level: resolveAssurance(
        [triage.record.outputData, shape(phaseDelivery.record)].map((output) =>
          projectStepOutput(output),
        ),
      ),
      stop: designChangeAsked({
        status: 'success',
        outputData: shape(fix.record) as never,
        artifacts: [],
      }),
      manifest: await readSpecManifest(
        {
          phase: { phaseId: LAST, phaseNumber: 2 },
          worktreePath: levels.worktree,
          crDocsDir: `${levels.worktree}/_rogo/change-requests/CR-1-levels`,
          changeRequestId: WORLD_CR,
        } as never,
        {
          plans: () => getPlanFileStore(),
          outputs: () => ({
            latestOutput: () => Promise.resolve(null),
            latestCrLevelOutput: () => Promise.resolve(null),
            latestOutputsPerPhase: () =>
              Promise.resolve([
                {
                  phaseId: LAST,
                  phaseNumber: 2,
                  recordId: phaseDelivery.id,
                  output: shape(phaseDelivery.record),
                },
              ]),
          }),
        },
      ),
    });
    const today = await answers(asLegacy);
    expect(today.level.level).toBe(3);
    expect(today.stop).toBe('The entry point is the design’s.');
    expect(today.manifest).toContain(E2E);
    expect(await answers(asDelivery)).toEqual(today);
  });

  // Below the gate: the plan reviewer's brief (`planReviewContract.promptBrief`) over a plan whose
  // record saved no result for its level's checks (a record from before they were recorded).
  // Before Phase 4 the brief said nothing of them — silence a reviewer reads as clear; now each
  // check its level names reads `not_checked`.
  it('C30: a delivery with no saved result for a check its level names — read as `not_checked`, never clear', async () => {
    const run = await designed('full');
    world = run.world;
    const output = Object.fromEntries(
      Object.entries(run.planner.record.outputData ?? {}).filter(([key]) => key !== 'checks'),
    );
    const brief = planReviewContract.promptBrief?.(
      { release_planner: unwrapPriorOutput(output) },
      { activityType: 'plan_review_l2', stepParameters: { cycle: 1, assuranceLevel: 2 } },
    );
    const ids = LEVEL_REGISTRY.checksOf(plannerLevel.id).map((check) => check.id);
    expect(ids.length).toBeGreaterThan(0);
    const lines = (brief ?? '').split('\n');
    for (const id of ids) {
      const named = `\`${id}\``;
      expect(
        lines.filter((line) => line.includes(named) && line.includes('not checked')),
        id,
      ).not.toEqual([]);
    }
  });

  // Below the gate: the committed file's reader (`structuredSpec`, the deliverable roster's spec
  // for the planner) and its writer (`resultFilesFor`), over the plan's real record. Before Phase
  // 2 a delivery-shaped `result.json` was refused; Phase 2.5 reads it by its `payload`
  // (`deliverables/submission-file.ts`), and still nothing writes the delivery into git.
  it('C31: `result.json` as a bare payload and as a delivery-shaped file — both read; nothing writes the delivery', async () => {
    const run = await designed('full');
    world = run.world;
    const spec = getDeliverableSpec('release_planner');
    const record = run.planner.record;
    const payload = record.outputData?.['payload'];
    const written = resultFilesFor(
      spec,
      { status: 'success', outputData: record.outputData as never, artifacts: [] },
      new Date(),
    );
    expect(written?.map((file) => file.file)).toEqual(['result.json']);
    expect(JSON.parse(written?.[0]?.content ?? 'null')).toEqual(payload);
    const bare = spec.validate(JSON.stringify(payload));
    expect(bare.ok).toBe(true);
    const shaped = spec.validate(JSON.stringify(asDelivery(record)));
    expect(shaped).toEqual(bare);
  });

  // Below the gate: a correction batch the workflow planned (`planDesignCorrection`), saved as
  // evidence (its JSON) as a history recorded before version 2 saved it (`asVersion1Batch`, its doer
  // side named `planner`), loaded back (`decodeDesignCorrectionBatch`). Phase 5: the consumers read
  // `producer`, the decoder reading both spellings.
  it('C32: a correction batch saved with `planner` loads; consumers read `producer`', () => {
    const base: CorrectionDelivery = {
      stepKey: 'cr/default-cr-4',
      activityType: 'detailed_design',
      recordId: 'detail-accepted',
      payloadDigest: 'payload-digest',
      ledgerDigest: 'ledger-digest',
    };
    const entry: FailedEntry = {
      source: 'reviewer',
      reviewer: 'plan_review_l2',
      producer: 'detailed_design',
      obligationId: 'check.levels#2',
      ledgerDigest: 'ledger-digest',
      deliveryRecordId: 'detail-accepted',
      reason: 'A file the plan places is not named.',
      toHold: 'The detail names every file.',
      anchor: 'P1',
      findingId: 'c1',
    };
    const batch = correctionOf(
      buildDefaultDefinition('cr'),
      'cr/default-cr-8',
      [
        {
          validator: 'plan_review_l2',
          recordId: 'plan-review-1',
          outputData: { failedList: [entry] },
        },
      ],
      [base],
    );
    if (batch === null) throw new Error('the plan round routes a design correction');
    const saved: Record<string, unknown> = structuredClone({ ...asVersion1Batch(batch) });
    expect(saved).toHaveProperty('planner');
    const loaded = decodeDesignCorrectionBatch(saved);
    expect(loaded.targets.map((target) => target.activityType)).toEqual(['detailed_design']);
    expect(Reflect.get(loaded, 'producer')).toEqual(saved['planner']);
  });
});
