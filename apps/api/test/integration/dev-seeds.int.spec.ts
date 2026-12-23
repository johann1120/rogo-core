// cr:test seeds (_plans/cr-test-seeds.md) over the fakes: a CR that has
// passed plan review is captured; a brand-new CR is instantiated from the
// seed with the branch, records and documents re-keyed; its start runs the
// sliced definition with the prior results handed in. Staleness and the
// quality gate refuse what they should.

/* eslint-disable security/detect-non-literal-fs-filename -- paths come from the seed store under a per-test temp dir */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { RoundPathLevel } from '../../src/change-requests/core/domain/inputs/placement.js';
import type {
  CrRun,
  RunStep,
  Seat,
  StepRound,
} from '../../src/change-requests/core/domain/run-history.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { CodeWorkflowDefinitionService } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getCrEvidence } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { getRecordPlacement } from '../../src/change-requests/core/ports/RecordPlacement.port.js';
import { getRunHistory } from '../../src/change-requests/core/ports/RunHistory.port.js';
import { getScopeContextResolver } from '../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { getSeedService } from '../../src/change-requests/core/ports/SeedService.port.js';
import { getWorkflowDefinitionService } from '../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { planDesignCorrection } from '../../src/change-requests/core/review-protocol/design-correction.js';
import { activityTypesOfStep } from '../../src/change-requests/core/seeds/boundaries.js';
import { createCrState } from '../../src/change-requests/core/state/create.js';
import { frozenValue } from '../../src/platform/core/domain/settings/frozen.js';
import { MAX_DOES_ENTRIES } from '../../src/platform/core/domain/settings/planning.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { fakeCrEvidenceRows } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { seedFakeRun } from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { seedRedo } from '../_helpers/store-records.js';
import { docRunHistory, type TestCrStore } from '../_helpers/store-runs.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const REPO = 'rogo-mvp-test';
const SCENARIO = 'readme-status';
const STAMP = '2026-09-10T12:00:00.000Z';

const DOC = (name: string): string => `# ${name}\n\n${'real content. '.repeat(12)}`;

// The CR-level records a run leaves behind through plan review (stepIndex
// 1..8 — the detailed design and its gate are 4 and 5 since mvp-rework 07, the test determination
// 6, the planner 7 and its gate 8). The intake's (stepIndex 0) the CR has from its creation: it is made
// with its intake result (stage 2, chunk 4c).
const RUN = [
  ['design_triage', { payload: { depth: 'minimal' }, assuranceLevel: 1, depth: 'minimal' }],
  ['solution_architect', { payload: { summary: 'one file' } }],
  ['design_review_l1', { payload: { verdict: 'approve' } }],
  ['detailed_design', { payload: { summary: ['one file'] } }],
  ['detailed_design_review_l1', { payload: { verdict: 'approve' } }],
  ['test_determination', { payload: { summary: 'one test' } }],
  ['release_planner', { payload: { phases: [{ name: 'p1' }] } }],
  ['plan_review_l1', { payload: { verdict: 'approve' } }],
] as const;

async function createStartedCr(harness: TestHarness): Promise<ChangeRequest> {
  const res = await request(harness.app)
    .post('/api/dev/change-requests')
    .set(auth)
    .send({
      repositoryId: TEST_IDS.repositoryId,
      title: `Refresh README status stamp [cr:test ${STAMP}]`,
      requirements: `# Refresh\n\nLast verified: ${STAMP}\n${'x'.repeat(80)}`,
      autoMerge: false,
      start: true,
    });
  expect(res.status).toBe(201);
  expect(res.body.workflowId).toBe(workflowIdFor(res.body.data.id as string));
  const cr = harness.store.changeRequests.get(res.body.data.id as string);
  if (!cr) throw new Error('CR row missing after create');
  // The fake engine runs nothing: put the CR where a run through plan review
  // would have left it.
  const running = { ...cr, status: 'implementation' };
  harness.store.changeRequests.set(cr.id, running);
  // Capture asks the interpreter where it is, because a gate's validators can
  // succeed and still ask for a revision. Position 8 is the phases step
  // (stepIndex 9) — the one after plan review, matching the `implementation`
  // status above; the recorded table starts at design, stepIndex 1.
  onStep(harness, cr.id, 8);
  return running;
}

// Explicitly checkpoint the fake run; records remain immutable outputs, never its cursor.
function fixtureStepStatus(index: number, position: number): 'success' | 'running' | 'pending' {
  if (index < position) return 'success';
  return index === position ? 'running' : 'pending';
}

function onStep(harness: TestHarness, crId: string, position: number): void {
  const definition = harness.store.crDefinitions.get(crId);
  if (definition === undefined) throw new Error('missing frozen definition');
  const state = createCrState({ crId, definitionHash: definition.hash });
  state.seq = (harness.store.crProjections.get(crId)?.seq ?? 0) + 1;
  const records = [...harness.store.activityRecords.values()].filter(
    (row) => row.changeRequestId === crId,
  );
  for (const [index, row] of definition.cr.steps.entries()) {
    const types = activityTypesOfStep(row);
    const key = `cr/${row.id}`;
    state.steps[`cr/${row.id}`] = {
      stepIndex: row.stepIndex,
      kind: row.kind,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      activityType: row.kind === 'activity' ? row.activityType : null,
      status: fixtureStepStatus(index, position),
      cycle: index <= position ? 1 : 0,
    };
    if (index >= position) continue;
    const own = records.filter((one) => types.includes(one.activityType));
    // A finished step names its accepted attempt, as the workflow's `retainResult` does (its
    // records are read from their placement, one-cr-store 8.4).
    const accepted = own.at(-1);
    const step = new Map(Object.entries(state.steps)).get(key);
    if (row.kind === 'activity' && accepted !== undefined && step !== undefined)
      step.deliveryRecordRef = { kind: 'activity_record', id: accepted.id };
  }
  const current = definition.cr.steps.at(position);
  if (current === undefined) throw new Error('no checkpoint step');
  state.position = {
    ...state.position,
    crStepKey: `cr/${current.id}`,
    crStepIndex: current.stepIndex,
    activityType: current.kind === 'activity' ? current.activityType : null,
    cycle: 1,
  };
  harness.store.crProjections.set(crId, {
    state,
    generation: 0,
    seq: state.seq,
    updatedAt: new Date().toISOString(),
  });
}

// The documents the boundary implies plus a step trail, as the steps deliver them: into Rogo's
// store and written into the worktree, never committed (_plans/cr-lands-as-one-commit.md 1.1). The
// run's one code change is committed, and every step is recorded as a success delivered on that
// head.
async function runThroughPlanReview(harness: TestHarness, cr: ChangeRequest): Promise<string> {
  const git = getGitService();
  const wt = cr.worktreePath;
  if (wt === null) throw new Error('CR has no worktree');
  const docs = crDocsDirRel(cr.crNumber, cr.slug);
  const written = [
    'assessment/requirements.md',
    'design/triage.md',
    'design/design.md',
    'design/detailed-design.md',
    'planning/triage.md',
    'plan.yaml',
    'steps/s2--solution_architect/cycle-1/result.json',
  ];
  const store = getProducedDocumentRepository();
  for (const rel of written) {
    await store.save(cr.id, null, `${docs}/${rel}`, DOC(rel));
    await git.writeFile(wt, `${docs}/${rel}`, DOC(rel));
  }
  await git.writeFile(wt, '_rogo/functional-areas.yaml', 'areas: []');
  // The code the run changed; the CR folder is never committed (the git adapter's guard).
  const { sha } = await git.commitAll(wt, 'everything through plan review', {
    paths: ['_rogo/functional-areas.yaml'],
  });
  if (sha === null) throw new Error('nothing committed');
  // After the CR was made: its intake record, delivered at the start commit,
  // is the earliest the run has.
  const base = Date.now() + 60_000;
  await getActivityRecordRepository().insertMany(
    RUN.map(([activityType, outputData], i) => ({
      changeRequestId: cr.id,
      phaseId: null,
      activityType,
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        parameters: { assuranceLevel: 1 },
        execution: { agentId: 'agent-1', harness: 'dsh', model: 'qwen' },
      },
      outputData: outputData,
      errorMessage: null,
      correlationId: null,
      deliveredSha: sha,
      startedAt: new Date(base + i * 60_000),
      completedAt: new Date(base + i * 60_000 + 30_000),
    })),
  );
  onStep(harness, cr.id, 8);
  harness.seedScenarios.set(`${REPO}/${SCENARIO}`, '{"name":"readme-status"}');
  return sha;
}

describe('dev seeds', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('captures a seed at plan_review and refuses to overwrite it', async () => {
    const cr = await createStartedCr(harness);
    const sha = await runThroughPlanReview(harness, cr);

    const body = { changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' };
    const res = await request(harness.app).post('/api/dev/seeds/capture').set(auth).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { dir, manifest } = res.body.data as { dir: string; manifest: Record<string, unknown> };
    expect(existsSync(path.join(dir, 'seed.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'db.json'))).toBe(true);
    expect(dir.endsWith(path.join(REPO, SCENARIO, 'plan_review'))).toBe(true);
    expect(manifest['boundaryStepIndex']).toBe(8);
    expect(manifest['stamp']).toBe(STAMP);
    expect(manifest['tip']).toEqual({ sha, source: 'deliveredSha' });
    expect(manifest).not.toHaveProperty('priorResults');
    expect(manifest['assurance']).toEqual({ level: 1, depth: 'minimal' });
    const quality = manifest['quality'] as {
      checks: { pass: boolean }[];
      judge: { verdict: string };
    };
    expect(quality.checks.every((c) => c.pass)).toBe(true);
    expect(quality.judge.verdict).toBe('accept');
    // The judge saw the requirements and the design.
    const prompt = harness.textCompletion.calls[0]?.prompt ?? '';
    expect(prompt).toContain('Last verified');
    expect(prompt).toContain('### design/design.md');
    const db = JSON.parse(readFileSync(path.join(dir, 'db.json'), 'utf8')) as {
      records: unknown[];
      documents: { path: string; content: string }[];
    };
    expect(db.records).toHaveLength(9);
    expect(db.documents.map((d) => d.path)).toContain('plan.yaml');
    expect(db.documents.some((d) => d.path.startsWith('steps/'))).toBe(false);
    // requirements.md is never committed — the seed carries the worktree's copy.
    expect(db.documents.find((d) => d.path === 'requirements.md')?.content).toContain(
      'Last verified',
    );

    const again = await request(harness.app).post('/api/dev/seeds/capture').set(auth).send(body);
    expect(again.status).toBe(409);
    expect(again.body.error?.code ?? again.body.code).toBe('SEED_EXISTS');
  });

  it('captures the checkpoint-owned frozen definition when current defaults are unavailable', async () => {
    const cr = await createStartedCr(harness);
    await runThroughPlanReview(harness, cr);
    vi.spyOn(getWorkflowDefinitionService(), 'resolveDefault').mockRejectedValue(
      new Error('new defaults unavailable'),
    );
    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('refuses a boundary the CR has not reached, and a judge rejection', async () => {
    const cr = await createStartedCr(harness);
    await runThroughPlanReview(harness, cr);
    // Only through solution_architect on THIS CR: delete the later records.
    for (const [id, r] of harness.store.activityRecords) {
      if (['release_planner', 'plan_review_l1'].includes(r.activityType)) {
        harness.store.activityRecords.delete(id);
      }
    }
    const notThere = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' });
    expect(notThere.status).toBe(409);
    expect(notThere.body.error?.code ?? notThere.body.code).toBe('SEED_NOT_CAPTURABLE');

    harness.textCompletion.setHandler(() => '{"verdict":"reject","reasons":["design is a stub"]}');
    const rejected = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'solution_architect' });
    expect(rejected.status).toBe(422);
    expect(JSON.stringify(rejected.body)).toContain('design is a stub');
    expect(
      await harness.seedStore.exists({
        repo: REPO,
        scenario: SCENARIO,
        step: 'solution_architect',
      }),
    ).toBe(false);
  });

  // The bug this guard exists for (found on the ledgerly rig run, CR-4): the
  // plan review gate ran its validator successfully and the validator asked
  // for a REVISION. Every covered step then had a `success` record, so the
  // record check alone called the boundary passed — while `plan.yaml` was
  // still the unrevised one the gate had just refused. Position is the truth.
  it('refuses a gate boundary while the gate is still cycling', async () => {
    const cr = await createStartedCr(harness);
    await runThroughPlanReview(harness, cr);
    // The interpreter is still ON the plan review gate (position 7 of a table
    // that starts at design — stepIndex 8), mid-cycle.
    onStep(harness, cr.id, 7);

    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' });

    expect(res.status).toBe(409);
    expect(res.body.error?.code ?? res.body.code).toBe('SEED_NOT_CAPTURABLE');
    expect(JSON.stringify(res.body)).toContain('still on');
    expect(
      await harness.seedStore.exists({ repo: REPO, scenario: SCENARIO, step: 'plan_review' }),
    ).toBe(false);
    // An earlier boundary is genuinely behind it and stays capturable.
    const earlier = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'release_planner' });
    expect(earlier.status).toBe(201);
  });

  // Its documents are read from Rogo's store (_plans/cr-lands-as-one-commit.md D5): the start
  // wrote requirements.md there, so a CR whose worktree is gone is captured all the same.
  it('captures without the worktree: a CR’s start puts its requirements.md in the store', async () => {
    const cr = await createStartedCr(harness);
    await runThroughPlanReview(harness, cr);
    // What a completed CR looks like: the workflow removed its worktree.
    harness.store.worktrees.clear();
    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('refuses to capture when the store holds no requirements.md for it', async () => {
    // A CR whose branch was cut when it was made: its requirements.md written into the worktree
    // only, never into the store, as no start ran for it.
    const made = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: `Refresh README status stamp [cr:test ${STAMP}]`,
      requirements: `# Refresh\n\nLast verified: ${STAMP}\n${'x'.repeat(80)}`,
      autoMerge: false,
    });
    const cr = { ...made, status: 'implementation' };
    harness.store.changeRequests.set(cr.id, cr);
    // It is on the phases step, position 8 of the table it started on.
    const definitions = new CodeWorkflowDefinitionService();
    const snapshot = {
      cr: await definitions.resolveDefault('cr'),
      phase: await definitions.resolveDefault('phase'),
    };
    harness.store.crDefinitions.set(cr.id, { ...snapshot, hash: hashDefinitions(snapshot) });
    onStep(harness, cr.id, 8);
    await runThroughPlanReview(harness, cr);
    await getActivityRecordRepository().insertMany([
      {
        changeRequestId: cr.id,
        phaseId: null,
        activityType: 'request_intake',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: { submitted: { kind: 'change' } },
        errorMessage: null,
        correlationId: null,
        startedAt: new Date('2026-09-10T12:00:00.000Z'),
        completedAt: new Date('2026-09-10T12:00:30.000Z'),
      },
    ]);
    // What a completed CR looks like: the workflow removed its worktree.
    harness.store.worktrees.clear();
    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: cr.id, repo: REPO, scenario: SCENARIO, step: 'plan_review' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('the store holds no requirements.md');
  });

  it('restores an early design boundary with its later rejected-review/base closure and exact document owners', async () => {
    const source = await createStartedCr(harness);
    const sha = await runThroughPlanReview(harness, source);
    const definitions = harness.store.crDefinitions.get(source.id);
    if (definitions === undefined) throw new Error('missing frozen definition');
    const rows = await getActivityRecordRepository().listForChangeRequest(source.id);
    const design = rows.find((row) => row.activityType === 'solution_architect');
    const planner = rows.find((row) => row.activityType === 'release_planner');
    const review = rows.find((row) => row.activityType === 'plan_review_l1');
    const opening = definitions.cr.steps.find(
      (step) => step.kind === 'activity' && step.activityType === 'solution_architect',
    );
    const planOpening = definitions.cr.steps.find(
      (step) => step.kind === 'activity' && step.activityType === 'release_planner',
    );
    const gate = definitions.cr.steps.find(
      (step) =>
        step.kind === 'gate_cycle' && step.config.producerActivityType === 'release_planner',
    );
    if (
      design === undefined ||
      planner === undefined ||
      review === undefined ||
      opening === undefined ||
      planOpening === undefined ||
      gate === undefined
    )
      throw new Error('missing correction fixture rows');
    const base = {
      stepKey: `cr/${opening.id}`,
      activityType: design.activityType,
      recordId: design.id,
      payloadDigest: 'design-payload',
      ledgerDigest: 'design-ledger',
    };
    const batch = planDesignCorrection({
      definition: definitions.cr,
      definitionHash: definitions.hash,
      generation: 0,
      gateStepKey: `cr/${gate.id}`,
      cycle: 1,
      rejected: [
        {
          validator: 'plan_review_l1',
          recordId: review.id,
          outputData: {
            failedList: [
              {
                source: 'reviewer',
                reviewer: 'plan_review_l1',
                producer: 'solution_architect',
                obligationId: 'design#1',
                ledgerDigest: 'design-ledger',
                deliveryRecordId: design.id,
                reason: 'Revise old claim',
                toHold: null,
                anchor: null,
                findingId: 'F1',
              },
            ],
          },
        },
      ],
      deliveries: [base],
      oldPhaseIds: ['old-phase-audit'],
      assurance: { level: 1, pinned: false, oneWayDoor: false },
      budgets: {},
    });
    if (batch === null) throw new Error('missing correction batch');
    const original = structuredClone(design);
    for (const key of ['id', 'createdAt', 'updatedAt']) Reflect.deleteProperty(original, key);
    const [corrected] = await getActivityRecordRepository().insertMany([
      {
        ...original,
        inputData: {
          changeRequestId: source.id,
          designCorrection: { operationKey: batch.operationKey, base },
          reviewedDeliveries: [
            {
              stepKey: `cr/${planOpening.id}`,
              activityType: planner.activityType,
              recordId: planner.id,
              payloadDigest: 'plan-payload',
              ledgerDigest: null,
            },
          ],
          panel: { memberRecordIds: [design.id] },
          hydrateFrom: design.id,
          answerTo: 'old-ask',
          budgetContinuationOwner: { changeRequestId: source.id, activityRecordId: design.id },
        },
        deliveredSha: sha,
        completedAt: new Date(Date.now() + 1_000_000),
      },
    ]);
    if (corrected === undefined) throw new Error('missing corrected design');
    onStep(harness, source.id, 8);
    const projection = harness.store.crProjections.get(source.id);
    if (projection === undefined) throw new Error('missing projection');
    const designStep = new Map(Object.entries(projection.state.steps)).get(base.stepKey);
    if (designStep === undefined) throw new Error('missing design owner');
    designStep.deliveryRecordRef = { kind: 'activity_record', id: corrected.id };
    const batchRef = await getCrEvidence().save({
      changeRequestId: source.id,
      generation: 0,
      key: 'correction-seed-fixture',
      kind: 'record_bundle',
      payload: { batch },
    });
    projection.state.designCorrectionHistoryRef = { kind: 'record_bundle', id: batchRef.id };
    projection.state.designCorrection = {
      ref: { kind: 'record_bundle', id: batchRef.id },
      stage: 'reopened',
      generation: 0,
      executionEpoch: 0,
      originGateKey: `cr/${gate.id}`,
      targetKeys: [base.stepKey],
      progress: {
        [base.stepKey]: {
          stage: 'delivered',
          reviewGateKey: `cr/${definitions.cr.steps.find((step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'solution_architect')?.id}`,
          minimumReviewCycle: 2,
          deliveryRef: { kind: 'activity_record', id: corrected.id },
        },
      },
    };
    const documents = getProducedDocumentRepository();
    const oldFolder = crDocsDirRel(source.crNumber, source.slug);
    await documents.save(
      source.id,
      design.id,
      `${oldFolder}/steps/old-design/output.md`,
      'exact old design bytes',
    );
    await documents.save(
      source.id,
      planner.id,
      `${oldFolder}/steps/old-plan/output.md`,
      'exact old planner bytes',
    );
    const ref = { repo: REPO, scenario: SCENARIO, step: 'solution_architect' };
    await getSeedService().capture({ changeRequestId: source.id, ...ref });
    const instantiate = await request(harness.app)
      .post('/api/dev/seeds/instantiate')
      .set(auth)
      .send(ref);
    expect(instantiate.status, JSON.stringify(instantiate.body)).toBe(201);
    const restored = instantiate.body.data.changeRequest as ChangeRequest;
    const inherited = await getActivityRecordRepository().listForChangeRequest(restored.id);
    const newDesign = inherited.find(
      (row) =>
        row.activityType === 'solution_architect' &&
        row.inputData?.['designCorrection'] !== undefined,
    );
    const oldDesign = inherited.find(
      (row) => row.activityType === 'solution_architect' && row.id !== newDesign?.id,
    );
    const oldPlanner = inherited.find((row) => row.activityType === 'release_planner');
    const oldReview = inherited.find((row) => row.activityType === 'plan_review_l1');
    expect(oldDesign).toBeDefined();
    expect(oldPlanner).toBeDefined();
    expect(oldReview).toBeDefined();
    expect(newDesign?.inputData).toMatchObject({
      changeRequestId: restored.id,
      designCorrection: {
        operationKey: JSON.stringify([0, `cr/${gate.id}`, 1, [oldReview?.id]]),
        base: { recordId: oldDesign?.id },
      },
      reviewedDeliveries: [{ recordId: oldPlanner?.id }],
      panel: { memberRecordIds: [oldDesign?.id] },
    });
    for (const field of ['budgetContinuationOwner', 'hydrateFrom', 'answerTo'])
      expect(newDesign?.inputData).not.toHaveProperty(field);
    expect(
      (await documents.byRecord(restored.id, oldDesign?.id ?? 'missing')).map((row) => row.content),
    ).toContain('exact old design bytes');
    expect(
      (await documents.byRecord(restored.id, oldPlanner?.id ?? 'missing')).map(
        (row) => row.content,
      ),
    ).toContain('exact old planner bytes');
    const seed = (restored.metadata?.['seed'] as { state: ReturnType<typeof createCrState> }).state;
    expect(seed).not.toHaveProperty('designCorrection');
    expect(seed.steps[`cr/${planOpening.id}`]).toMatchObject({ status: 'pending', cycle: 0 });
    const historical = await getCrEvidence().load(
      restored.id,
      seed.designCorrectionHistoryRef?.id ?? 'missing',
    );
    expect(historical).toMatchObject({
      purpose: 'design_correction_progress',
      progress: { [base.stepKey]: { stage: 'delivered', deliveryRef: { id: newDesign?.id } } },
    });
  });

  it.each([
    'duplicate',
    'missing',
    'foreign',
  ] as const)('refuses %s seed record provenance before creating or writing a new CR', async (failure) => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const ref = { repo: REPO, scenario: SCENARIO, step: 'plan_review' };
    await getSeedService().capture({ changeRequestId: source.id, ...ref });
    const files = await harness.seedStore.read(ref);
    if (failure === 'duplicate') {
      const row = files.db.records[0];
      if (row === undefined) throw new Error('missing source record');
      files.db.records.push({ ...row });
    } else if (failure === 'missing')
      files.db.records = files.db.records.filter(
        (row) => row.activityType !== 'solution_architect',
      );
    else files.db.state.crId = 'foreign-cr';
    await harness.seedStore.write(ref, files);
    const before = {
      crs: harness.store.changeRequests.size,
      records: harness.store.activityRecords.size,
      evidence: fakeCrEvidenceRows(harness.store).size,
    };
    await expect(getSeedService().instantiate(ref)).rejects.toThrow();
    expect({
      crs: harness.store.changeRequests.size,
      records: harness.store.activityRecords.size,
      evidence: fakeCrEvidenceRows(harness.store).size,
    }).toEqual(before);
  });

  it('instantiates its full checkpoint and exact historical document owners', async () => {
    const source = await createStartedCr(harness);
    const sha = await runThroughPlanReview(harness, source);
    const original = [...harness.store.activityRecords.values()].find(
      (row) => row.changeRequestId === source.id && row.activityType === 'solution_architect',
    );
    if (original === undefined) throw new Error('design record missing');
    const documents = getProducedDocumentRepository();
    const historicalPath = `${crDocsDirRel(source.crNumber, source.slug)}/steps/design/cycle-1/output.md`;
    await documents.save(source.id, original.id, historicalPath, 'older full design 🦊');
    await documents.save(source.id, original.id, historicalPath, 'newer full design 🦊');
    const canonicalRelative = 'design/design.md';
    const canonicalPath = `${crDocsDirRel(source.crNumber, source.slug)}/${canonicalRelative}`;
    for (const [content, intent] of [
      [DOC(canonicalRelative), 'canonical-first'],
      ['temporary design', 'canonical-second'],
      [DOC(canonicalRelative), 'canonical-return'],
    ] as const)
      await documents.save(source.id, null, canonicalPath, content, intent);
    for (const [content, intent] of [
      ['external A', 'historical-first'],
      ['external B', 'historical-second'],
      ['external A', 'historical-return'],
    ] as const)
      await documents.save(source.id, null, `${historicalPath}.external`, content, intent);
    const ref = { repo: REPO, scenario: SCENARIO, step: 'plan_review' };
    expect(
      (
        await request(harness.app)
          .post('/api/dev/seeds/capture')
          .set(auth)
          .send({ changeRequestId: source.id, ...ref })
      ).status,
    ).toBe(201);

    const inst = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    const created = inst.body.data.changeRequest as ChangeRequest;
    expect(created.id).not.toBe(source.id);
    expect(created.crNumber).toBe(source.crNumber + 1);
    expect(created.status).toBe('draft');
    expect(created.title).toBe(source.title);
    expect(inst.body.data.classification.class).toBe('fresh');

    // The worktree: the seed's files under the NEW CR's docs folder, written from the store and
    // never committed (_plans/cr-lands-as-one-commit.md D4, D5).
    const git = getGitService();
    const newDocs = crDocsDirRel(created.crNumber, created.slug);
    const oldDocs = crDocsDirRel(source.crNumber, source.slug);
    const wt = created.worktreePath;
    if (wt === null) throw new Error('instantiated CR has no worktree');
    const inWorktree = (rel: string) => git.readFile(TEST_IDS.repositoryId, created.id, rel);
    expect(await inWorktree(`${newDocs}/design/design.md`)).toContain('real content');
    expect(
      await inWorktree(`${newDocs}/steps/s2--solution_architect/cycle-1/result.json`),
    ).not.toBeNull();
    expect(await inWorktree(`${oldDocs}/design/design.md`)).toBeNull();
    expect(await git.readCommittedFile(wt, `${newDocs}/design/design.md`)).toBeNull();
    expect(
      [...(harness.store.worktrees.get(`${TEST_IDS.repositoryId}/${created.id}`)?.commits ?? [])]
        .flatMap((commit) => commit.paths)
        .filter((p) => p.startsWith('_rogo/change-requests/')),
    ).toEqual([]);
    // The new CR's own requirements.md (written by create at the NEW path)
    // survives the move: the seed's docs never overwrite it.
    expect(
      await git.readFile(TEST_IDS.repositoryId, created.id, `${newDocs}/requirements.md`),
    ).toContain('Last verified');

    // Records re-keyed, deliveredSha kept, marked as seeded — and the
    // intake's, which the CR was created with (made through the gateway,
    // stage 2 chunk 4c).
    const rows = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === created.id,
    );
    expect(rows).toHaveLength(9);
    const copied = rows.filter((r) => r.activityType !== 'request_intake');
    expect(copied).toHaveLength(8);
    expect(copied.every((r) => r.deliveredSha === sha)).toBe(true);
    expect(copied.every((r) => r.inputData?.['seededFrom'] !== undefined)).toBe(true);
    const intake = rows.find((r) => r.activityType === 'request_intake');
    expect(intake?.status).toBe('success');
    expect(created.originKey).toMatch(/^seed:/);
    // Documents under the new folder.
    expect(harness.store.producedDocuments.has(`${created.id}:${newDocs}/plan.yaml`)).toBe(true);
    const design = copied.find((row) => row.activityType === 'solution_architect');
    if (design === undefined) throw new Error('copied design missing');
    expect(
      (await documents.byRecord(created.id, design.id))
        .filter((row) => row.path.endsWith('/steps/design/cycle-1/output.md'))
        .map((row) => row.content),
    ).toEqual(['older full design 🦊', 'newer full design 🦊']);
    expect(await documents.byRecord(created.id, original.id)).toEqual([]);
    for (const [path, expected] of [
      [
        `${newDocs}/${canonicalRelative}`,
        [
          // The run's own delivery of it (runThroughPlanReview), then the three written here.
          [DOC(canonicalRelative), null],
          [DOC(canonicalRelative), 'canonical-first'],
          ['temporary design', 'canonical-second'],
          [DOC(canonicalRelative), 'canonical-return'],
        ],
      ],
      [
        `${newDocs}/steps/design/cycle-1/output.md.external`,
        [
          ['external A', 'historical-first'],
          ['external B', 'historical-second'],
          ['external A', 'historical-return'],
        ],
      ],
    ] as const)
      expect(
        (await documents.history(created.id, path)).map((row) => [row.content, row.writeIntentId]),
      ).toEqual(expected);
    // The seed itself is untouched.
    expect(await harness.seedStore.exists(ref)).toBe(true);

    // Its settings are taken at this start, at its repository (settings-registry 3.1): a seed
    // carries none from the run it came from.
    const repository = { level: 'repository', id: TEST_IDS.repositoryId } as const;
    await harness.settings.override(MAX_DOES_ENTRIES, 6, repository);
    expect(await harness.frozenSettings.read(created.id)).toBeNull();

    const started = await request(harness.app).post(`/api/dev/seeds/${created.id}/start`).set(auth);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const kept = await harness.frozenSettings.read(created.id);
    expect(frozenValue(kept, MAX_DOES_ENTRIES)).toBe(6);
    expect(harness.store.startedWorkflows.get(`cr-${created.id}`)?.input.settings).toEqual(kept);
    // An override made after the start changes neither the row nor the input.
    await harness.settings.override(MAX_DOES_ENTRIES, 3, repository);
    expect(frozenValue(await harness.frozenSettings.read(created.id), MAX_DOES_ENTRIES)).toBe(6);
    expect(
      harness.store.startedWorkflows.get(`cr-${created.id}`)?.input.settings?.[
        MAX_DOES_ENTRIES.key
      ],
    ).toBe(6);
    expect(started.body.fromStepIndex).toBe(9);
    expect(started.body.completedSteps).toBe(8);
    const wf = harness.store.startedWorkflows.get(`cr-${created.id}`);
    expect(wf?.input.definition.steps[0]?.stepIndex).toBe(1);
    // No stop asked: none claimed, none handed to the run.
    expect(wf?.input).not.toHaveProperty('stopAfter');
    expect(harness.store.changeRequests.get(created.id)?.stopAfter ?? null).toBeNull();
    // The seeded progress is the store's, written before the start; the input carries ids only
    // (one-cr-store 8.3).
    expect(wf?.input.continues).toBe(true);
    const seed = harness.store.crProjections.get(created.id)?.state;
    expect(seed?.crId).toBe(created.id);
    expect(
      Object.values(seed?.steps ?? {})
        .filter((step) => step.status === 'success')
        .map((step) => step.stepIndex),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Its accepted attempt, remapped to the restored record (one-cr-store 8.4).
    const planner = Object.values(seed?.steps ?? {}).find((step) => step.stepIndex === 7);
    const restoredOutput = harness.store.activityRecords.get(
      planner?.deliveryRecordRef?.id ?? '',
    )?.outputData;
    expect(restoredOutput).toEqual({ payload: { phases: [{ name: 'p1' }] } });
    expect(seed).not.toHaveProperty('priorResults');
    // The row's recorded definition is the slice, hashed like /start does.
    const recorded = harness.store.crDefinitions.get(created.id);
    expect(recorded?.cr.steps[0]?.stepIndex).toBe(1);

    // A plain /start on an instantiated CR is refused: it would run the full table.
    const again = await request(harness.app).post(`/api/dev/seeds/${created.id}/start`).set(auth);
    expect(again.status).toBe(409);
    // Claimed once (stage 4, 7a): who started it is recorded, and a second start is refused.
    expect(again.body.error.code).toBe('ALREADY_STARTED');
    expect(harness.store.changeRequests.get(created.id)?.startedBy).toBe(auth['x-test-user']);
  });

  // The CR's creation is the first boundary (stage 2, chunk 4h): no step of
  // the table, the intake result the CR is made with, its brief and intake
  // documents in the store and its record pinned to the head its start
  // delivered on — no start commit (_plans/cr-lands-as-one-commit.md D5).
  it('a seed through request_intake is a CR made with its intake result, started from the first step', async () => {
    const source = await createStartedCr(harness);
    // This boundary has delivered intake only; none of the design steps ran.
    onStep(harness, source.id, 0);
    harness.seedScenarios.set(`${REPO}/${SCENARIO}`, '{"name":"readme-status"}');
    const ref = { repo: REPO, scenario: SCENARIO, step: 'request_intake' };
    // The start put the intake documents in the store and wrote them into the worktree; its
    // intake record names the branch head, and nothing of the CR folder was committed.
    const docs = crDocsDirRel(source.crNumber, source.slug);
    const intake = [...harness.store.activityRecords.values()].find(
      (r) => r.changeRequestId === source.id && r.activityType === 'request_intake',
    );
    const tree = harness.store.worktrees.get(`${TEST_IDS.repositoryId}/${source.id}`);
    expect(intake?.deliveredSha).not.toBeNull();
    expect(intake?.deliveredSha).toBe(tree?.headSha);
    expect(
      [...harness.store.producedDocuments.keys()].some((key) =>
        key.startsWith(`${source.id}:${docs}/assessment/`),
      ),
    ).toBe(true);
    expect((tree?.commits ?? []).flatMap((commit) => commit.paths)).toEqual([]);

    const captured = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: source.id, ...ref });
    expect(captured.status, JSON.stringify(captured.body)).toBe(201);
    const manifest = captured.body.data.manifest as Record<string, unknown>;
    expect(manifest['boundaryStepIndex']).toBe(0);
    expect(manifest).not.toHaveProperty('priorResults');

    const inst = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    const created = inst.body.data.changeRequest as ChangeRequest;
    const rows = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === created.id,
    );
    // Its only record is the one it was made with.
    expect(rows.map((r) => r.activityType)).toEqual(['request_intake']);

    // A failure before the workflow gives the claim back (stage 4, 7a), so the retry starts it.
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(
      new Error('the scope is away'),
    );
    const failed = await request(harness.app).post(`/api/dev/seeds/${created.id}/start`).set(auth);
    expect(failed.status).toBe(500);
    expect(harness.store.changeRequests.get(created.id)?.startedBy).toBeNull();
    expect(harness.store.startedWorkflows.has(`cr-${created.id}`)).toBe(false);
    // It failed before its settings were taken: the retry takes them.
    expect(await harness.frozenSettings.read(created.id)).toBeNull();

    // An unknown stop is refused before anything is claimed.
    const unknownStop = await request(harness.app)
      .post(`/api/dev/seeds/${created.id}/start`)
      .set(auth)
      .send({ stopAfter: 'plan' });
    expect(unknownStop.status).toBe(400);
    expect(harness.store.changeRequests.get(created.id)?.startedBy).toBeNull();

    // A start asking for a stop (design:bench, design-levels-adoption 0.3) claims it with the
    // start and hands it to the run, which parks after the detailed design's gate.
    const started = await request(harness.app)
      .post(`/api/dev/seeds/${created.id}/start`)
      .set({ 'x-test-user': 'auth0|seeder' })
      .send({ stopAfter: 'detailed_design' });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(harness.store.changeRequests.get(created.id)?.startedBy).toBe('auth0|seeder');
    expect(harness.store.changeRequests.get(created.id)?.stopAfter).toBe('detailed_design');
    expect(harness.store.startedWorkflows.get(`cr-${created.id}`)?.input.stopAfter).toBe(
      'detailed_design',
    );
    // A seed restores a CR past its start: it carries nothing.
    expect(harness.store.changeRequests.get(created.id)?.carried ?? null).toBeNull();
    expect(started.body.fromStepIndex).toBe(1);
    expect(await harness.frozenSettings.read(created.id)).not.toBeNull();
    const wf = harness.store.startedWorkflows.get(`cr-${created.id}`);
    expect(wf?.input.continues).toBe(true);
    const seed = harness.store.crProjections.get(created.id)?.state;
    expect(seed?.crId).toBe(created.id);
    expect(Object.values(seed?.steps ?? {}).every((step) => step.status === 'pending')).toBe(true);
  });

  it('classifies staleness: a contract change refuses, a prompt change warns', async () => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const ref = { repo: REPO, scenario: SCENARIO, step: 'plan_review' };
    await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: source.id, ...ref });

    const fresh = await request(harness.app).get('/api/dev/seeds').set(auth);
    expect(fresh.status).toBe(200);
    expect(fresh.body.data[0].classification.class).toBe('fresh');

    harness.seedFingerprints.prompt = 'prompt-v2';
    const soft = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(soft.status).toBe(201);
    expect(soft.body.data.classification.class).toBe('soft');
    expect(soft.body.data.classification.soft.join(' ')).toContain('prompt for');

    harness.seedFingerprints.contract = 'contract-v2';
    const hard = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(hard.status).toBe(409);
    expect(hard.body.error?.code ?? hard.body.code).toBe('SEED_STALE');
    const listed = await request(harness.app).get('/api/dev/seeds').set(auth);
    expect(listed.body.data[0].classification.class).toBe('hard');

    const removed = await request(harness.app)
      .delete(`/api/dev/seeds/${REPO}/${SCENARIO}/plan_review`)
      .set(auth);
    expect(removed.status).toBe(200);
    const gone = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(gone.status).toBe(404);
  });
});

// The run history the harness's CR store documents hold (run-history seeds specs below).
function runStore(): ReturnType<typeof docRunHistory> {
  return docRunHistory((getCrStore() as TestCrStore).memory);
}

async function roundTree(round: StepRound): Promise<unknown> {
  const history = getRunHistory();
  const records = await history.recordsOfRound(round.id);
  return {
    number: round.number,
    openedBy: round.openedBy,
    gateCycle: round.gateCycle,
    source: round.source,
    records: records
      .map((record) => `${record.activityType}@${record.seat?.kind}:${record.seat?.key}`)
      .toSorted((a, b) => a.localeCompare(b)),
    children: await stepsTree(await history.childStepsOf(round.id)),
  };
}

async function stepsTree(list: readonly RunStep[]): Promise<unknown[]> {
  const history = getRunHistory();
  const out: unknown[] = [];
  for (const step of list) {
    const rounds: unknown[] = [];
    for (const round of await history.roundsOf(step.id)) rounds.push(await roundTree(round));
    out.push({
      stepKey: step.stepKey,
      kind: step.kind,
      stepIndex: step.stepIndex,
      phaseNumber: step.phaseNumber,
      rounds,
    });
  }
  return out;
}

// The CR's tree as a reader sees it, with no ids: what a seeded CR must share with its source.
async function treeOf(crId: string): Promise<unknown> {
  const history = getRunHistory();
  const current = await history.currentRun(crId);
  const runs: unknown[] = [];
  for (const run of await history.runs(crId)) {
    runs.push({
      number: run.number,
      reason: run.reason,
      open: run.endedAt === null,
      source: run.source,
      steps: await stepsTree(await history.stepsOf(run.id)),
    });
  }
  return { current: current?.number ?? null, runs };
}

function level(
  stepKey: string,
  stepIndex: number,
  round: number,
  more: Partial<RoundPathLevel> = {},
): RoundPathLevel {
  return {
    stepKey,
    stepIndex,
    round,
    kind: 'activity',
    phaseNumber: null,
    gateCycle: null,
    phaseId: null,
    ...more,
  };
}

// activity-data-model 3.6: a seed carries the run history its records sit in. A seeded CR has the
// same run · step · round tree as its source, under new ids; a seed captured before run history is
// placed by the inference rule; the intake record is the one record outside runs and rounds.
describe('dev seeds — run history', () => {
  let harness: TestHarness;
  const ref = { repo: REPO, scenario: SCENARIO, step: 'plan_review' };

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  function recordOf(crId: string, activityType: string): ActivityRecordRow {
    const row = [...harness.store.activityRecords.values()].find(
      (r) => r.changeRequestId === crId && r.activityType === activityType,
    );
    if (row === undefined) throw new Error(`no ${activityType} record`);
    return row;
  }

  // Places the source's records as the executor would: a send-back's round 2 holding a gate's
  // producer and a panel member, a consolidator, and a nested implementation → phase → step whose
  // second round a redo opened.
  async function placeSource(crId: string): Promise<CrRun> {
    const run = await getRecordPlacement().openRun({
      changeRequestId: crId,
      cause: { kind: 'start' },
      startedBy: null,
    });
    const phaseId = '00000000-0000-4000-8000-00000000ph01';
    // The phase its rounds ran for, in its document: a round names only a phase it holds.
    harness.store.implementationPhases.set(phaseId, {
      id: phaseId,
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'Phase 1',
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
    // The redo its second developer round was opened by, in its document: a round a redo opened
    // names only a redo it holds.
    const redoId = '00000000-0000-4000-8000-0000000000aa';
    seedRedo(harness.store, crId, redoId);
    const nested = (round: number, more: Partial<RoundPathLevel>): RoundPathLevel[] => [
      level('implementation', 9, 1, { kind: 'child_workflow' }),
      level('phase-1', 0, 1, { kind: 'phase', phaseNumber: 1, phaseId }),
      level('developer', 0, round, { phaseNumber: 1, phaseId, ...more }),
    ];
    const layout: [string, RoundPathLevel[], Seat][] = [
      ['design_triage', [level('design_triage', 1, 1)], { kind: 'single', key: 'main' }],
      [
        'solution_architect',
        [level('design', 2, 2, { kind: 'gate_cycle', gateCycle: 2, openedBy: 'send_back' })],
        { kind: 'single', key: 'main' },
      ],
      [
        'design_review_l1',
        [level('design', 2, 2, { kind: 'gate_cycle', gateCycle: 2 })],
        { kind: 'panel_member', key: 'm1' },
      ],
      [
        'detailed_design',
        [level('detailed_design', 4, 1, { kind: 'gate_cycle', gateCycle: 1 })],
        { kind: 'single', key: 'main' },
      ],
      [
        'detailed_design_review_l1',
        [level('detailed_design', 4, 1, { kind: 'gate_cycle', gateCycle: 1 })],
        { kind: 'panel_consolidator', key: 'consolidator' },
      ],
      ['test_determination', [level('test_determination', 6, 1)], { kind: 'single', key: 'main' }],
      ['release_planner', nested(1, {}), { kind: 'single', key: 'main' }],
      [
        'plan_review_l1',
        nested(2, { openedBy: 'redo', redoRequestId: redoId }),
        { kind: 'single', key: 'main' },
      ],
    ];
    for (const [activityType, path, seat] of layout) {
      const placement = await getRecordPlacement().place({
        changeRequestId: crId,
        runNumber: run.number,
        path,
        seat,
        source: 'workflow',
      });
      const record = recordOf(crId, activityType);
      runStore().addRecord({
        id: record.id,
        runId: placement.runId,
        roundId: placement.roundId,
        seat: placement.seat,
      });
    }
    return run;
  }

  async function captureAndInstantiate(sourceId: string): Promise<ChangeRequest> {
    const captured = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: sourceId, ...ref });
    expect(captured.status, JSON.stringify(captured.body)).toBe(201);
    const inst = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    return inst.body.data.changeRequest as ChangeRequest;
  }

  it('a seeded CR has the same run · step · round tree as its source, under new ids', async () => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const sourceRun = await placeSource(source.id);
    // The source's state counts rounds on a step past the boundary too (the boundary clear keeps
    // them, as a redo does), with a redo on it: the seeded CR never ran that step.
    const projection = harness.store.crProjections.get(source.id);
    if (projection === undefined) throw new Error('no source state');
    projection.state.run = 1;
    projection.state.rounds = { design_triage: 1, design: 2, cr_reviewer: 3 };
    projection.state.roundRedos = {
      design: { requestId: '00000000-0000-4000-8000-0000000000bb', generation: 0 },
      cr_reviewer: { requestId: '00000000-0000-4000-8000-0000000000cc', generation: 0 },
    };

    const created = await captureAndInstantiate(source.id);
    // The seed state's counters are the copied tree's, path for path, at its latest round: the
    // step past the boundary has none (its first round in the seeded run is round 1, `first`), and
    // its redo goes with it.
    const treeRounds = {
      design_triage: 1,
      design: 2,
      detailed_design: 1,
      implementation: 1,
      'implementation/phase-1': 1,
      'implementation/phase-1/developer': 2,
      test_determination: 1,
    };
    const seeded = await getSeedService().seedInputFor(created.id);
    expect(seeded?.run).toBe(1);
    expect(seeded?.rounds).toEqual(treeRounds);
    expect(Object.keys(seeded?.roundRedos ?? {})).toEqual(['design']);

    // The seed file carries the tree and each record's placement — never the intake's.
    const { db } = await harness.seedStore.read(ref);
    expect(db.runHistory?.runs.map((run) => run.number)).toEqual([sourceRun.number]);
    expect(db.records.find((r) => r.activityType === 'request_intake')?.placement).toBeUndefined();
    expect(db.records.filter((r) => r.placement !== undefined)).toHaveLength(8);

    const sourceTree = await treeOf(source.id);
    expect(await treeOf(created.id)).toEqual(sourceTree);
    expect(sourceTree).toMatchObject({ current: 1, runs: [{ number: 1, open: true }] });

    // New ids, the new CR's; the source's redo request and phase row are not carried over.
    const store = runStore();
    const runs = store.runs.filter((run) => run.changeRequestId === created.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).not.toBe(sourceRun.id);
    expect(store.currentRunIds.get(created.id)).toBe(runs[0]?.id);
    const rounds = store.rounds.filter((round) => round.runId === runs[0]?.id);
    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds.every((round) => round.redoRequestId === null && round.phaseId === null)).toBe(
      true,
    );
    expect(rounds.find((round) => round.openedBy === 'redo')?.number).toBe(2);
    // Every copied record is placed, in the new CR's run; the new CR's intake is not.
    const placed = store.records.filter((record) => record.changeRequestId === created.id);
    expect(placed).toHaveLength(8);
    expect(new Set(placed.map((record) => record.runId))).toEqual(new Set([runs[0]?.id]));
    const intake = recordOf(created.id, 'request_intake');
    expect(store.records.some((record) => record.id === intake.id)).toBe(false);

    // The seeded start carries on in the copied run: no second run, the input names it.
    const started = await request(harness.app).post(`/api/dev/seeds/${created.id}/start`).set(auth);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(harness.store.startedWorkflows.get(`cr-${created.id}`)?.input.run).toBe(1);
    expect(harness.store.crProjections.get(created.id)?.state.rounds).toEqual(treeRounds);
    expect(store.runs.filter((run) => run.changeRequestId === created.id)).toHaveLength(1);
  });

  it('an old seed (no run history) is placed by inference at instantiation', async () => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const captured = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: source.id, ...ref });
    expect(captured.status, JSON.stringify(captured.body)).toBe(201);

    // Rewrite the seed as one captured before run history: no tree, no placements, no run on its
    // state — and the step keys the executor wrote then; the plan review's second gate cycle.
    const definition = await getWorkflowDefinitionService().resolveDefault('cr');
    const stepOf = (activityType: string) =>
      definition.steps.find((step) => activityTypesOfStep(step).includes(activityType));
    const files = await harness.seedStore.read(ref);
    delete files.db.runHistory;
    delete files.db.state.run;
    delete files.db.state.rounds;
    for (const record of files.db.records) {
      delete record.placement;
      const step = stepOf(record.activityType);
      if (step === undefined || record.activityType === 'request_intake') continue;
      const cycle = record.activityType === 'plan_review_l1' ? 2 : 1;
      record.inputData = {
        ...record.inputData,
        stepKey: `${step.id}--${record.activityType}/cycle-${String(cycle)}`,
      };
    }
    await harness.seedStore.write(ref, files);

    const inst = await request(harness.app).post('/api/dev/seeds/instantiate').set(auth).send(ref);
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    const created = inst.body.data.changeRequest as ChangeRequest;

    const store = runStore();
    const runs = store.runs.filter((run) => run.changeRequestId === created.id);
    expect(runs).toMatchObject([{ number: 1, reason: 'start', source: 'inferred', endedAt: null }]);
    expect(store.currentRunIds.get(created.id)).toBe(runs[0]?.id);
    const history = getRunHistory();
    for (const [activityType] of RUN) {
      const record = recordOf(created.id, activityType);
      const placed = store.records.find((r) => r.id === record.id);
      const round = store.rounds.find((r) => r.id === placed?.roundId);
      const step = store.steps.find((s) => s.id === round?.runStepId);
      expect(step?.stepKey, activityType).toBe(stepOf(activityType)?.id);
      expect(round?.source).toBe('inferred');
      expect(placed?.seat).toEqual({ kind: 'single', key: 'main' });
    }
    // A gate's record carries its cycle on its round: the plan review's cycle 2, its gate's only
    // record here, opens the gate's first round as a send-back.
    const reviewRound = store.rounds.find(
      (r) =>
        r.id ===
        store.records.find((p) => p.id === recordOf(created.id, 'plan_review_l1').id)?.roundId,
    );
    expect(stepOf('plan_review_l1')?.kind).toBe('gate_cycle');
    expect(reviewRound).toMatchObject({ number: 1, openedBy: 'send_back', gateCycle: 2 });
    // The intake stays outside runs and rounds.
    const intake = recordOf(created.id, 'request_intake');
    expect(store.records.some((record) => record.id === intake.id)).toBe(false);
    expect((await history.currentRunRecords(created.id)).map((r) => r.activityType)).not.toContain(
      'request_intake',
    );
    // The seed state takes the run and the rounds the tree holds.
    const seed = await getSeedService().seedInputFor(created.id);
    expect(seed?.run).toBe(1);
    // …exactly the paths the inferred tree holds rounds for.
    const treePaths = [...new Set(RUN.map(([type]) => stepOf(type)?.id ?? ''))].toSorted((a, b) =>
      a.localeCompare(b),
    );
    expect(Object.keys(seed?.rounds ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual(
      treePaths,
    );
    expect(seed?.rounds?.[stepOf('design_triage')?.id ?? '']).toBe(1);
  });
});

// The source's first record of a type (run 2's, in the fixture below: run 1's come after).
function firstRecordOf(h: TestHarness, crId: string, activityType: string): ActivityRecordRow {
  for (const row of h.store.activityRecords.values()) {
    if (row.changeRequestId === crId && row.activityType === activityType) return row;
  }
  throw new Error(`no ${activityType} record`);
}

// A seed is one run's prefix (_plans/activity-data-model.md 5.1, readers.md §9): the capture reads
// the source's current run (and its intake, outside runs), never an earlier run's records or the
// documents they own. The source here has run 1 (ended) and run 2 (current), with records of both
// kept (as a restart keeps them, Phase 6).
describe('dev seeds — the current run’s prefix', () => {
  let harness: TestHarness;
  const ref = { repo: REPO, scenario: SCENARIO, step: 'plan_review' };

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  // Run 1 ended, run 2 current; every record the source has so far (but the intake) is run 2's.
  function twoRuns(crId: string): { old: string; current: string } {
    const at = new Date();
    const base = { changeRequestId: crId, redoRequestId: null, startedAt: at, startedBy: null };
    const old = '00000000-0000-4000-8000-0000000run01';
    const current = '00000000-0000-4000-8000-0000000run02';
    seedFakeRun(harness.store, {
      ...base,
      id: old,
      number: 1,
      reason: 'start',
      endedAt: at,
      endReason: 'restarted',
      source: 'workflow',
    });
    seedFakeRun(
      harness.store,
      {
        ...base,
        id: current,
        number: 2,
        reason: 'restart',
        endedAt: null,
        endReason: null,
        source: 'workflow',
      },
      { current: true },
    );
    for (const [id, row] of harness.store.activityRecords) {
      if (row.changeRequestId === crId && row.activityType !== 'request_intake')
        harness.store.activityRecords.set(id, { ...row, runId: current });
    }
    return { old, current };
  }

  // A record of run 1 for the source, finished after every record of run 2.
  function earlierRun(
    crId: string,
    runId: string,
    activityType: string,
    over: Partial<ActivityRecordRow> = {},
  ): ActivityRecordRow {
    const at = new Date(Date.now() + 3_600_000);
    const row: ActivityRecordRow = {
      id: `00000000-0000-4000-8000-${String(harness.store.activityRecords.size).padStart(12, '0')}`,
      changeRequestId: crId,
      phaseId: null,
      activityType,
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { parameters: { assuranceLevel: 1 } },
      outputData: { payload: { phases: [{ name: 'run 1' }] } },
      errorMessage: null,
      correlationId: null,
      deliveredSha: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
      runId,
      ...over,
    };
    harness.store.activityRecords.set(row.id, row);
    return row;
  }

  it('captures the current run’s records and their documents, never an earlier run’s', async () => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const { old } = twoRuns(source.id);
    // Run 1's planner finished last: the latest success of its type, were runs merged.
    const stale = earlierRun(source.id, old, 'release_planner');
    const docs = getProducedDocumentRepository();
    const folder = crDocsDirRel(source.crNumber, source.slug);
    await docs.save(source.id, stale.id, `${folder}/planning/run-1.md`, DOC('run 1 plan'));
    const current = firstRecordOf(harness, source.id, 'release_planner');
    await docs.save(source.id, current.id, `${folder}/planning/run-2.md`, DOC('run 2 plan'));

    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: source.id, ...ref });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const { db } = await harness.seedStore.read(ref);
    const ids = db.records.map((r) => r.id);
    expect(ids).not.toContain(stale.id);
    expect(ids).toContain(current.id);
    // The intake (outside runs) and the eight steps through plan review, run 2's.
    expect(db.records).toHaveLength(9);
    expect(db.records.find((r) => r.activityType === 'request_intake')).toBeDefined();
    const owners = db.documentRevisions.map((r) => r.activityRecordId);
    expect(owners).toContain(current.id);
    expect(owners).not.toContain(stale.id);
    expect(db.documentRevisions.map((r) => r.path)).not.toContain('planning/run-1.md');
  });

  it('refuses when only an earlier run passed a step: the current run has not', async () => {
    const source = await createStartedCr(harness);
    await runThroughPlanReview(harness, source);
    const { old } = twoRuns(source.id);
    // Run 2's plan review failed; run 1's succeeded. The old run never answers.
    const review = firstRecordOf(harness, source.id, 'plan_review_l1');
    harness.store.activityRecords.set(review.id, { ...review, status: 'failed' });
    earlierRun(source.id, old, 'plan_review_l1', {
      outputData: { payload: { verdict: 'approve' } },
    });

    const res = await request(harness.app)
      .post('/api/dev/seeds/capture')
      .set(auth)
      .send({ changeRequestId: source.id, ...ref });
    expect(res.status).toBe(409);
    expect(res.body.error?.code ?? res.body.code).toBe('SEED_NOT_CAPTURABLE');
    expect(JSON.stringify(res.body)).toContain('no success record');
  });
});
