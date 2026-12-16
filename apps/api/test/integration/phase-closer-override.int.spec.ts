// A person's acceptance of blocked phase steps names one exact closer attempt.
// The ordinary-review baseline beside this file stays unchanged.

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OVERRIDE_MD, stepFileRel } from '../../src/change-requests/core/deliverables/index.js';
import {
  completionBindingOf,
  planStepCompletion,
} from '../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { recordCompletion } from '../../src/change-requests/core/doer-reviewer/delivery.js';
import type { PhaseCloserBlock } from '../../src/change-requests/core/domain/phase-closer-block.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getCrStateReader } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { acceptedCompletionsForRun } from '../../src/change-requests/core/review-protocol/completion-acceptance.js';
import { fakeCrEvidenceRows } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const PHASE = 'phase-1';
const RECORD = 'closer-1';
const STEP = 'phase-1--default-phase-5--phase_closer/cycle-1';
const BLOCK: PhaseCloserBlock = {
  activityRecordId: RECORD,
  statusesReadable: true,
  steps: [{ step: 'S7', status: 'blocked', note: 'The requested hardware is unavailable.' }],
};

describe('phase closer acceptance', () => {
  let h: TestHarness;
  let id: string;

  function live(closer: PhaseCloserBlock = BLOCK): void {
    setProjectedControlFixture(h.store, id, {
      status: 'blocked',
      stepIndex: 5,
      phaseId: PHASE,
      park: {
        kind: 'closer',
        reason: 'steps blocked: S7',
        closer,
        recordIds: [closer.activityRecordId],
      },
    });
  }

  function park(closer: PhaseCloserBlock = BLOCK): void {
    const cr = h.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('no CR');
    h.store.changeRequests.set(id, { ...cr, status: 'blocked' });
    const at = new Date();
    h.store.eventLog.push({
      id: randomUUID(),
      eventType: 'cr.blocked',
      changeRequestId: id,
      correlationId: 'corr-closer',
      occurredAt: at,
      createdAt: at,
      entityType: 'change_request',
      entityId: id,
      eventData: {
        stepIndex: 5,
        activityType: 'phase_closer',
        blockKind: 'error',
        reason: 'steps blocked: S7',
        gate: { phaseId: PHASE, producer: 'developer', closer },
      },
    });
    live(closer);
  }

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    const created = await request(h.app).post('/api/dev/change-requests').set(PERSON).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Accept a blocked phase',
      requirements: 'r',
    });
    expect(created.status).toBe(201);
    id = created.body.data.id as string;
    expect((await request(h.app).post(`/api/change-requests/${id}/start`).set(PERSON)).status).toBe(
      202,
    );
    h.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: id,
      phaseNumber: 1,
      phaseName: 'P1',
      status: 'blocked',
      description: null,
      commitSha: null,
    });
    const at = new Date();
    h.store.activityRecords.set(RECORD, {
      id: RECORD,
      changeRequestId: id,
      phaseId: PHASE,
      activityType: 'phase_closer',
      agentId: null,
      status: 'blocked',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { activityType: 'phase_closer', stepKey: STEP },
      outputData: null,
      errorMessage: 'steps blocked: S7',
      correlationId: 'corr-closer',
      deliveredSha: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    park();
    h.store.sentSignals.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  const expected = { stepIndex: 5, phaseId: PHASE, activityRecordId: RECORD };

  function accept(body: object) {
    return request(h.app).post(`/api/change-requests/${id}/override-review`).set(PERSON).send(body);
  }

  // The acceptance as recorded: in Rogo's store, the worktree carrying the same bytes, and never
  // committed (_plans/cr-lands-as-one-commit.md D5).
  async function file(): Promise<string | null> {
    const cr = h.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('no CR');
    const git = getGitService() as FakeGitService;
    const path = await git.resolveWorktreePath(cr.repositoryId, id);
    const rel = stepFileRel(cr.crNumber, cr.slug, STEP, OVERRIDE_MD);
    const stored = (await getProducedDocumentRepository().latest(id, rel))?.content ?? null;
    expect(git.worktreeFile(path, rel)).toBe(stored);
    expect(await git.readCommittedFile(path, rel)).toBeNull();
    return stored;
  }

  async function nothingDone(): Promise<void> {
    expect(await file()).toBeNull();
    expect(h.store.sentSignals).toEqual([]);
  }

  function saveBoundCloser(generation = 0): void {
    const record = h.store.activityRecords.get(RECORD);
    if (record === undefined) throw new Error('fixture closer missing');
    const assessment = planStepCompletion({
      transition: 'close_phase',
      targetAttempt: RECORD,
      binding: completionBindingOf({ generation, conditionSetRevision: 'completion-v1' }),
      level: 'developer',
      recordId: null,
      sourceRevision: 'accepted-plan',
      steps: BLOCK.steps,
      permittedWork: [],
      requireBinding: true,
    });
    h.store.activityRecords.set(RECORD, {
      ...record,
      outputData: recordCompletion(
        {
          shape: 'system_result',
          summary: 'blocked',
          blockedSteps: BLOCK.steps,
          statusesReadable: true,
        },
        { assessments: [assessment], current: assessment.inputDigest },
      ),
    });
  }

  it('retains an explicit authorization of unavailable evidence in the existing override control', async () => {
    saveBoundCloser();
    const response = await accept({ reason: 'Accept this exact hardware gap', expected });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const evidence = [...fakeCrEvidenceRows(h.store).values()].find(
      (row) => row.kind === 'override',
    );
    expect(evidence?.payload).toMatchObject({
      completionAuthorizations: [
        {
          actor: 'ada@example.com',
          kind: 'closer_acceptance',
          transition: 'close_phase',
          targetAttempt: RECORD,
          subjectDigest: expect.any(String),
          binding: { generation: 0 },
        },
      ],
    });
    const repeat = await accept({ reason: 'Accept this exact hardware gap', expected });
    expect(repeat.status).toBe(202);
    expect(
      [...fakeCrEvidenceRows(h.store).values()].filter((row) => row.kind === 'override'),
    ).toHaveLength(1);
  });

  it('uses only the applied control, keeping a merely filed acceptance pending', async () => {
    saveBoundCloser();
    expect((await accept({ reason: 'Accept this exact hardware gap', expected })).status).toBe(202);
    expect(await acceptedCompletionsForRun(id, 0)).toEqual([]);
    const evidence = [...fakeCrEvidenceRows(h.store).values()].find(
      (row) => row.kind === 'override',
    );
    const document = h.store.crDocuments.get(id);
    const state = h.store.crProjections.get(id)?.state;
    if (evidence === undefined || document === undefined || state === undefined)
      throw new Error('fixture control missing');
    const key = state.position.phaseStepKey;
    if (key === null) throw new Error('fixture position missing');
    const steps = new Map(Object.entries(state.steps));
    const step = steps.get(key);
    if (step === undefined) throw new Error('fixture step missing');
    steps.set(key, {
      ...step,
      status: 'success',
      overrideRef: { kind: 'control', id: evidence.id },
    });
    state.steps = Object.fromEntries(steps);
    h.store.crDocuments.set(id, {
      ...document,
      view: { ...document.view, progress: { state, updatedAt: new Date().toISOString() } },
    });
    expect(await acceptedCompletionsForRun(id, 0)).toMatchObject([
      { authorization: { targetAttempt: RECORD, kind: 'closer_acceptance' } },
    ]);
  });

  it('rejects a stale completion generation before writing or signalling acceptance', async () => {
    saveBoundCloser(1);
    const response = await accept({ reason: 'Accept old inputs', expected });
    expect(response.status).toBe(409);
    await nothingDone();
  });

  it('records the trusted blocked steps and person beside the exact closer, then signals', async () => {
    const response = await accept({
      reason: 'Accept the unavailable hardware step.',
      expected,
      steps: [{ step: 'FORGED', status: 'blocked', note: 'Untrusted request data' }],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const content = await file();
    expect(content).toContain('# Blocked steps accepted');
    expect(content).toContain('- by: ada@example.com');
    expect(content).toContain('- closer activity record: closer-1');
    expect(content).toContain('- step statuses readable: true');
    expect(content).toContain('- S7: blocked — The requested hardware is unavailable.');
    expect(content).not.toContain('FORGED');
    expect(h.store.sentSignals).toEqual([]);
    expect(h.store.sentUpdates).toHaveLength(1);
    expect(h.store.sentUpdates[0]).toMatchObject({
      workflowId: `cr-${id}`,
      update: 'crInput',
      args: [{ kind: 'override', by: 'ada@example.com', parkId: expect.any(String) }],
    });
  });

  it('records an explicit acceptance of unreadable statuses', async () => {
    const unreadable = { activityRecordId: RECORD, statusesReadable: false, steps: [] };
    park(unreadable);
    const response = await accept({
      reason: 'Accept carrying on without readable statuses.',
      expected,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    expect(await file()).toContain('- step statuses readable: false');
    expect(await file()).toContain('Step statuses were unreadable');
    expect(h.store.sentUpdates[0]?.args[0]).toMatchObject({
      kind: 'override',
      position: { stepKey: `phase:${PHASE}/default-phase-5` },
    });
  });

  it.each([
    ['no expected attempt', { reason: 'Accept it.' }, 'CR_NOT_CONTROLLABLE'],
    [
      'no closer record ID',
      { reason: 'Accept it.', expected: { stepIndex: 5, phaseId: PHASE } },
      'CR_NOT_CONTROLLABLE',
    ],
    [
      'an earlier closer',
      { reason: 'Accept it.', expected: { ...expected, activityRecordId: 'old-closer' } },
      'STALE',
    ],
  ])('refuses %s before any write or signal', async (_label, body, code) => {
    const response = await accept(body);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe(code);
    await nothingDone();
  });

  it('refuses a snapshot that still names the previous closer', async () => {
    const snapshots = getCrSnapshotService();
    const previous = await snapshots.getSnapshot(id, null);
    vi.spyOn(snapshots, 'getSnapshot').mockResolvedValue(previous);
    live({ ...BLOCK, activityRecordId: 'closer-2' });
    const response = await accept({
      reason: 'Accept it.',
      expected: { ...expected, activityRecordId: 'closer-2' },
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('STALE');
    await nothingDone();
  });

  it('rechecks the live attempt after reading the snapshot', async () => {
    const reader = getCrStateReader();
    const read = reader.read.bind(reader);
    let reads = 0;
    vi.spyOn(reader, 'read').mockImplementation(async (crId) => {
      if (++reads === 3) live({ ...BLOCK, activityRecordId: 'closer-2' });
      return read(crId);
    });
    const response = await accept({ reason: 'Accept it.', expected });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('STALE');
    await nothingDone();
  });

  it('refuses a closer with no readable step folder', async () => {
    const row = h.store.activityRecords.get(RECORD);
    if (row === undefined) throw new Error('no closer');
    h.store.activityRecords.set(RECORD, { ...row, inputData: {} });
    const response = await accept({ reason: 'Accept it.', expected });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CR_NOT_CONTROLLABLE');
    await nothingDone();
  });
});
