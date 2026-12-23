import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// What a blocked and a failed change request's snapshot carries
// (failures-always-visible): the facts a fresh tab has to say what failed,
// where and why — read from storage, with no live event. Pinned as fixture
// JSON (`test/fixtures/snapshots/`) against the fake snapshot service, so a
// change to what the page loads shows up as a diff of those files.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NewBaseConflict,
  NewBaseConflictItem,
} from '../../src/change-requests/core/domain/base-conflict.js';
import type { CrSnapshot } from '../../src/change-requests/core/domain/snapshot.js';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import { readCrStateView } from '../../src/change-requests/core/pipeline/read-cr-state-view.js';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const PUSH_FAILED =
  'post-run: push failed: fatal: unable to access github.com: gnutls_handshake() failed';

function event(
  h: TestHarness,
  crId: string,
  eventType: WorkflowEventType,
  at: string,
  eventData: Record<string, unknown>,
): void {
  h.store.eventLog.push({
    id: randomUUID(),
    eventType,
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: crId,
    eventData,
    createdAt: new Date(at),
  });
}

function seedRecord(
  h: TestHarness,
  crId: string,
  activityType: string,
  over: {
    status: string;
    errorMessage?: string | null;
    deliveryError?: string | null;
    // The gate-cycle round, as the executor persists it; absent on a record
    // stored before cycles were kept.
    cycle?: number;
    outputData?: Record<string, unknown> | null;
    createdAt?: Date;
  },
): string {
  const at = over.createdAt ?? new Date('2026-10-08T00:50:00Z');
  const id = randomUUID();
  h.store.activityRecords.set(id, {
    id,
    changeRequestId: crId,
    phaseId: null,
    activityType,
    agentId: null,
    status: over.status,
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      activityType,
      stepKey: `gate-3--${activityType}/cycle-${String(over.cycle ?? 1)}`,
      ...(over.cycle !== undefined && { parameters: { cycle: over.cycle } }),
    },
    outputData: over.outputData ?? null,
    errorMessage: over.errorMessage ?? null,
    deliveryError: over.deliveryError ?? null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  });
  return id;
}

// `s` seconds from now: after the status change the spec just wrote.
function later(s: number): string {
  return new Date(Date.now() + s * 1000).toISOString();
}

// `s` seconds ago: a record the gate ran before it parked.
function ago(s: number): Date {
  return new Date(Date.now() - s * 1000);
}

// A review gate that ran out of cycles and parked: the status, the gate's
// exhaustion, then its park — `finishExhaustedGate`'s order.
async function parkExhausted(
  h: TestHarness,
  crId: string,
  gate: { stepIndex: number; producer: string; validators: string[] },
): Promise<void> {
  const reason = 'gate cycle: 1 cycles exhausted with must-fix comments outstanding';
  await setCrFixtureStatus(
    h.store,
    crId,
    'blocked',
    `step ${String(gate.stepIndex)} blocked: ${reason}`,
  );
  event(h, crId, 'cr.gate.max_cycles', later(1), {
    producer: gate.producer,
    validators: gate.validators,
    accumulated: [],
    passed: false,
    mustFixOutstanding: true,
  });
  event(h, crId, 'cr.blocked', later(2), {
    stepIndex: gate.stepIndex,
    activityType: null,
    blockKind: 'error',
    reason,
    gate: { phaseId: null, producer: gate.producer },
  });
}

// A final review's stored output: the contract's hoisted decision beside the
// verdict, as `toOutput` writes it.
function finalReview(
  decision: 'approved' | 'rejected',
  comments: unknown,
): Record<string, unknown> {
  return {
    contractId: 'cr_review@1',
    decision,
    comments: 'rendered summary',
    payload: { decision, comments, issues: [] },
  };
}

// A design review's stored output, as its contract writes it.
function designReview(verdict: string, comments: unknown[]): Record<string, unknown> {
  return {
    contractId: 'design_review@1',
    decision: verdict === 'revise' ? 'rejected' : 'approved',
    payload: { verdict, revisionId: 1, conditions: [], comments, mustAnswer: [] },
  };
}

const CONFLICT = [
  'Merge conflict with a later hand commit to the same picker code — pick which behaviour wins.',
  'The hand commit on main reorders the picker by recency.',
  'This change orders it alphabetically.',
];

// The part of the snapshot that says what went wrong — stable across runs
// (no ids, no clock), so it can sit in a fixture file.
function failureView(snapshot: CrSnapshot | null): string {
  if (snapshot === null) throw new Error('no snapshot');
  const view = {
    status: snapshot.changeRequest.status,
    parkedGate: snapshot.parkedGate,
    problem:
      snapshot.problem === null
        ? null
        : {
            ...snapshot.problem,
            at: '<at>',
            activityRecordId: snapshot.problem.activityRecordId === null ? null : '<record>',
          },
    gateExhaustions: snapshot.gateExhaustions.map((g) => ({ ...g, occurredAt: '<at>' })),
    records: snapshot.crActivityRecords.map((r) => ({
      activityType: r.activityType,
      status: r.status,
      errorMessage: r.errorMessage,
      deliveryError: r.deliveryError ?? null,
    })),
  };
  return `${JSON.stringify(view, null, 2)}\n`;
}

// A merge conflict with the target branch, for the rows below (merge-conflict-with-main 3.1).
const REASON = 'Merge conflict with develop in src/picker.ts, logo.png';
const GATE_REASON = `cr_reviewer produced no verdict: ${REASON}`;

function found(changeRequestId: string, activityType = 'cr_reviewer'): NewBaseConflict {
  return {
    changeRequestId,
    source: 'check',
    redoRequestId: null,
    activityType,
    targetBranch: 'develop',
    targetSha: 't'.repeat(40),
    oursSha: 'o'.repeat(40),
    commits: [{ sha: 'c'.repeat(40), subject: 'fix(web): the picker the other way' }],
    commitsTotal: 3,
    files: ['src/picker.ts', 'logo.png'],
  };
}
const TEXT: NewBaseConflictItem = {
  path: 'src/picker.ts',
  ordinal: 0,
  kind: 'text',
  why: null,
  leftPath: null,
  rightPath: null,
  left: 'a\n',
  right: 'b\n',
  base: 'c\n',
  contextBefore: '',
  contextAfter: '',
  startLine: 3,
};
const ITEMS: NewBaseConflictItem[] = [
  TEXT,
  { ...TEXT, ordinal: 1, startLine: 9 },
  {
    ...TEXT,
    path: 'logo.png',
    ordinal: 2,
    kind: 'file',
    why: 'binary',
    left: null,
    right: null,
    base: null,
    startLine: null,
  },
];

// The final review's park, as the gate writes it when its validator was refused.
async function parkFinalReview(h: TestHarness, crId: string, reason: string, s = 2): Promise<void> {
  await setCrFixtureStatus(h.store, crId, 'blocked', `step 8 blocked: ${reason}`);
  event(h, crId, 'cr.blocked', later(s), {
    stepIndex: 10,
    activityType: null,
    blockKind: 'error',
    reason,
    gate: { phaseId: null, producer: 'cr_reviewer' },
  });
}

describe('CR snapshot — what a failure leaves for a fresh tab', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });
  function fixtureSnapshot(crId: string, viewer: null) {
    installStoredCrFixture(h.store, crId);
    return getCrSnapshotService().getSnapshot(crId, viewer);
  }
  afterEach(() => {
    resetAllPorts();
  });

  it('a CR blocked by a failed push after its design review', async () => {
    const cr = await seedChangeRequest(h, { status: 'design_review' });
    const recordId = seedRecord(h, cr.id, 'design_review_l1', {
      status: 'success',
      deliveryError: PUSH_FAILED,
    });
    // The design review gate of the CR's own definition: its park names no
    // activity, so the record is found by the gate's activity types.
    const draft = await fixtureSnapshot(cr.id, null);
    const gate = draft?.workflowDefinition.steps.find(
      (step) =>
        step.kind === 'gate_cycle' &&
        step.config.validatorActivityTypes.includes('design_review_l1'),
    );
    if (gate === undefined) throw new Error('no design review gate');
    await setCrFixtureStatus(h.store, cr.id, 'blocked', `step ${String(gate.stepIndex)} blocked`);
    event(h, cr.id, 'cr.blocked', new Date(Date.now() + 1000).toISOString(), {
      stepIndex: gate.stepIndex,
      activityType: null,
      blockKind: 'error',
      reason: PUSH_FAILED,
      gate: { phaseId: null, producer: 'solution_architect' },
    });

    const snapshot = await fixtureSnapshot(cr.id, null);
    await expect(failureView(snapshot)).toMatchFileSnapshot(
      '../fixtures/snapshots/blocked-cr.json',
    );
    expect(snapshot?.problem?.activityRecordId).toBe(recordId);
  });

  // A person's wait enters `blocked` with no `cr.blocked`: the older park is
  // over, and the human-wait UI owns the state (failures-always-visible 2.1).
  it('park → resume → a person’s wait answers no problem', async () => {
    const cr = await seedChangeRequest(h, { status: 'design_review' });
    await setCrFixtureStatus(h.store, cr.id, 'blocked', `step 3 blocked: ${PUSH_FAILED}`);
    event(h, cr.id, 'cr.blocked', new Date(Date.now() + 1000).toISOString(), {
      stepIndex: 3,
      activityType: null,
      blockKind: 'error',
      reason: PUSH_FAILED,
      gate: { phaseId: null, producer: 'solution_architect' },
    });
    const parked = await fixtureSnapshot(cr.id, null);
    expect(parked?.problem).toMatchObject({ kind: 'blocked', reason: PUSH_FAILED });

    await setCrFixtureStatus(h.store, cr.id, 'design_review', 'resume from block');
    const resumed = await fixtureSnapshot(cr.id, null);
    expect(resumed?.problem).toBeNull();

    // Entered later than the park was published: the clock moved on 1.1 s, not waited for.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 1100);
      await setCrFixtureStatus(h.store, cr.id, 'blocked', 'awaiting human verdict');
      const waiting = await fixtureSnapshot(cr.id, null);
      expect(waiting?.problem).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Override wherever the workflow allows it (_plans/next-actions.md 4.4, "Baseline — intended
  // changes"): a gate step's park allows it whether its gate ran out of cycles or its step crashed.
  it('a gate park the workflow allows Override on is overridable, exhausted or not', async () => {
    const cr = await seedChangeRequest(h, { status: 'final_review' });
    await setCrFixtureStatus(
      h.store,
      cr.id,
      'blocked',
      'step 8 blocked: gate cycle: 1 cycles exhausted',
    );
    event(h, cr.id, 'cr.gate.max_cycles', later(1), {
      producer: 'cr_reviewer',
      validators: ['cr_review'],
      accumulated: [],
      passed: false,
      mustFixOutstanding: true,
    });
    event(h, cr.id, 'cr.blocked', later(2), {
      stepIndex: 10,
      activityType: null,
      blockKind: 'error',
      reason: 'gate cycle: 1 cycles exhausted',
      gate: { phaseId: null, producer: 'cr_reviewer' },
    });
    const exhausted = await fixtureSnapshot(cr.id, null);
    expect(exhausted?.problem).toMatchObject({ overridable: true });

    // A later park of the same gate with no exhaustion before it: a crash.
    event(h, cr.id, 'cr.blocked', later(3), {
      stepIndex: 10,
      activityType: null,
      blockKind: 'error',
      reason: 'post-run: push failed',
      gate: { phaseId: null, producer: 'cr_reviewer' },
    });
    const crashed = await fixtureSnapshot(cr.id, null);
    expect(crashed?.problem).toMatchObject({ overridable: true, reason: 'post-run: push failed' });
  });

  // The park banner says what the reviewer said (Phase 3): the rejecting
  // reviews of the gate's last cycle ride on the problem, read from the
  // records already in the snapshot.
  describe('a review gate that ran out of cycles carries its rejecting reviews', () => {
    const FINAL = { stepIndex: 10, producer: 'cr_reviewer', validators: ['cr_reviewer'] };

    it('one rejecting reviewer — its list, summary first', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const id = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'success',
        cycle: 1,
        createdAt: ago(5),
        outputData: finalReview('rejected', CONFLICT),
      });
      await parkExhausted(h, cr.id, FINAL);

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem).toMatchObject({ kind: 'blocked', overridable: true });
      expect(snapshot?.problem?.reviews).toEqual([
        { activityType: 'cr_reviewer', activityRecordId: id, lists: [CONFLICT] },
      ]);
    });

    it('mixed approve and reject in one cycle — only the rejecting one, only the last cycle', async () => {
      const cr = await seedChangeRequest(h, { status: 'design_review' });
      const draft = await fixtureSnapshot(cr.id, null);
      const gate = draft?.workflowDefinition.steps.find(
        (step) =>
          step.kind === 'gate_cycle' &&
          step.config.validatorActivityTypes.includes('design_review_l2'),
      );
      if (gate === undefined) throw new Error('no design review gate');
      // Cycle 1: a lens objected; it approved the revision in cycle 2.
      seedRecord(h, cr.id, 'design_review_ops', {
        status: 'success',
        cycle: 1,
        createdAt: ago(9),
        outputData: designReview('revise', [
          {
            id: 'c1',
            doc: 'design.md',
            sectionId: 'Ops',
            comment: ['No runbook.'],
            kind: 'must_fix',
          },
        ]),
      });
      seedRecord(h, cr.id, 'design_review_ops', {
        status: 'success',
        cycle: 2,
        createdAt: ago(5),
        outputData: designReview('approve', []),
      });
      const rejecting = seedRecord(h, cr.id, 'design_review_l2', {
        status: 'success',
        cycle: 2,
        createdAt: ago(4),
        outputData: designReview('revise', [
          {
            id: 'c1',
            doc: 'design.md',
            sectionId: 'Coverage',
            comment: ['R4 is not covered.', 'The Coverage table has no row for it.'],
            kind: 'must_fix',
          },
          {
            id: 'c2',
            doc: 'design.md',
            sectionId: 'Risks',
            comment: ['Why now?'],
            kind: 'question',
          },
        ]),
      });
      await parkExhausted(h, cr.id, {
        stepIndex: gate.stepIndex,
        producer: 'solution_architect',
        validators: ['design_review_l2', 'design_review_ops'],
      });

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem?.reviews).toEqual([
        {
          activityType: 'design_review_l2',
          activityRecordId: rejecting,
          lists: [['R4 is not covered.', 'The Coverage table has no row for it.']],
        },
      ]);
    });

    it('an old failed attempt followed by a rejection — the rejection, apart from the record the park is about', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const crashed = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: 'agent crashed',
        cycle: 1,
        createdAt: ago(9),
      });
      const rejected = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'success',
        cycle: 1,
        createdAt: ago(4),
        outputData: finalReview('rejected', CONFLICT),
      });
      await parkExhausted(h, cr.id, FINAL);

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem?.reviews).toEqual([
        { activityType: 'cr_reviewer', activityRecordId: rejected, lists: [CONFLICT] },
      ]);
      // The park names the gate's attempts in the order they ran (one-cr-store 8.4: by placement,
      // as the workflow's `spent.recordIds` named them): the rail opens on the latest, the rejection;
      // the old failed attempt is still among them.
      expect(snapshot?.problem?.activityRecordId).toBe(rejected);
      const view = await readCrStateView(cr.id);
      expect(view?.state.park?.recordIds).toEqual([crashed, rejected]);
    });

    it('a review stored before this change — its string read as a one-entry list', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const id = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'success',
        createdAt: ago(4),
        outputData: finalReview('rejected', 'The migration is not reversible.'),
      });
      await parkExhausted(h, cr.id, FINAL);

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem?.reviews).toEqual([
        {
          activityType: 'cr_reviewer',
          activityRecordId: id,
          lists: [['The migration is not reversible.']],
        },
      ]);
    });

    it('a park that is not a review gate running out carries none', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'success',
        cycle: 1,
        createdAt: ago(4),
        outputData: finalReview('rejected', CONFLICT),
      });
      await setCrFixtureStatus(h.store, cr.id, 'blocked', 'step 8 blocked: post-run: push failed');
      event(h, cr.id, 'cr.blocked', later(2), {
        stepIndex: 10,
        activityType: null,
        blockKind: 'error',
        reason: 'post-run: push failed',
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });
      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem?.reviews).toEqual([]);
    });
  });

  // A merge conflict with the target branch (_plans/merge-conflict-with-main.md 3.1): the park
  // carries it only when the record the park is about is one the check refused — the gate's
  // record ids never hold that record (0.1) — and a later park of anything else shows its own
  // reason, the merge conflict still open or not.
  describe('a merge conflict with the target branch', () => {
    it('the final review refused on it: bound through the refused record, never overridable', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const refused = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: REASON,
        cycle: 1,
        createdAt: ago(5),
      });
      const merge = await getBaseConflicts().open(found(cr.id), ITEMS, refused);
      // Whatever the gate events say: an exhaustion right before the park.
      event(h, cr.id, 'cr.gate.max_cycles', later(1), {
        producer: 'cr_reviewer',
        validators: ['cr_reviewer'],
        accumulated: [],
        passed: false,
        mustFixOutstanding: false,
      });
      await parkFinalReview(h, cr.id, GATE_REASON);

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem).toMatchObject({
        kind: 'blocked',
        reason: GATE_REASON,
        stepIndex: 10,
        activityRecordId: refused,
        overridable: false,
        reviews: [],
      });
      expect(snapshot?.problem?.conflict).toEqual({
        id: merge.id,
        source: 'check',
        activityType: 'cr_reviewer',
        targetBranch: 'develop',
        targetSha: 't'.repeat(40),
        oursSha: 'o'.repeat(40),
        commits: [{ sha: 'c'.repeat(40), subject: 'fix(web): the picker the other way' }],
        commitsTotal: 3,
        files: [
          { path: 'src/picker.ts', conflicts: 2 },
          { path: 'logo.png', conflicts: 1 },
        ],
        conflicts: 3,
        proposed: 0,
        decided: 0,
        proposalState: 'queued',
        proposalError: null,
      });
    });

    it('refused again after a Resume: bound through the newer refusal', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const first = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: REASON,
        createdAt: ago(9),
      });
      const merge = await getBaseConflicts().open(found(cr.id), ITEMS, first);
      await parkFinalReview(h, cr.id, GATE_REASON, 1);
      const again = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: REASON,
        createdAt: new Date(Date.parse(later(2))),
      });
      expect((await getBaseConflicts().open(found(cr.id), ITEMS, again)).id).toBe(merge.id);
      await parkFinalReview(h, cr.id, GATE_REASON, 3);

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem).toMatchObject({ activityRecordId: again, overridable: false });
      expect(snapshot?.problem?.conflict?.id).toBe(merge.id);
    });

    it('the close refused on it: bound through the closer’s record', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const refused = seedRecord(h, cr.id, 'cr_closer', {
        status: 'failed',
        errorMessage: REASON,
        createdAt: ago(5),
      });
      const merge = await getBaseConflicts().open(found(cr.id, 'cr_closer'), ITEMS, refused);
      await setCrFixtureStatus(h.store, cr.id, 'blocked', `step 11 blocked: ${REASON}`);
      event(h, cr.id, 'cr.blocked', later(2), {
        stepIndex: 13,
        activityType: 'cr_closer',
        blockKind: 'error',
        reason: REASON,
      });

      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem).toMatchObject({ activityRecordId: refused, overridable: false });
      expect(snapshot?.problem?.conflict).toMatchObject({
        id: merge.id,
        activityType: 'cr_closer',
      });
    });

    it('a later park the merge conflict did not refuse shows its own reason, the row still open', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const refused = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: REASON,
        createdAt: ago(9),
      });
      const merge = await getBaseConflicts().open(found(cr.id), ITEMS, refused);
      await parkFinalReview(h, cr.id, GATE_REASON, 1);
      // Resumed: the check could not be made this time, which stores nothing and clears nothing.
      const unchecked =
        'Could not check whether develop merges into this change request: the fetch timed out';
      const failedLater = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: unchecked,
        createdAt: new Date(Date.parse(later(2))),
      });
      await parkFinalReview(h, cr.id, `cr_reviewer produced no verdict: ${unchecked}`, 3);

      expect((await getBaseConflicts().current(cr.id))?.id).toBe(merge.id);
      const snapshot = await fixtureSnapshot(cr.id, null);
      expect(snapshot?.problem).toMatchObject({
        reason: `cr_reviewer produced no verdict: ${unchecked}`,
        activityRecordId: failedLater,
        conflict: null,
      });
    });

    // `recordOf` answers the older failed record — the refusal — for the later park: the
    // binding holds only for a record of this park's own run.
    it('a review gate that ran out after the park it refused keeps its reviews and its override', async () => {
      const cr = await seedChangeRequest(h, { status: 'final_review' });
      const refused = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'failed',
        errorMessage: REASON,
        cycle: 1,
        createdAt: ago(9),
      });
      await getBaseConflicts().open(found(cr.id), ITEMS, refused);
      await parkFinalReview(h, cr.id, GATE_REASON, 1);
      // Resumed: the reviewer ran and sent the work back; the merge conflict was not cleared.
      const review = seedRecord(h, cr.id, 'cr_reviewer', {
        status: 'success',
        cycle: 1,
        createdAt: new Date(Date.parse(later(2))),
        outputData: finalReview('rejected', CONFLICT),
      });
      event(h, cr.id, 'cr.gate.max_cycles', later(3), {
        producer: 'cr_reviewer',
        validators: ['cr_reviewer'],
        accumulated: [],
        passed: false,
        mustFixOutstanding: true,
      });
      event(h, cr.id, 'cr.blocked', later(4), {
        stepIndex: 10,
        activityType: null,
        blockKind: 'error',
        reason: 'gate cycle: 1 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });

      const snapshot = await fixtureSnapshot(cr.id, null);
      // The exhausted park names the gate's attempts in the order they ran (one-cr-store 8.4): the
      // rail opens on the latest, the review that sent the work back.
      expect(snapshot?.problem).toMatchObject({
        activityRecordId: review,
        overridable: true,
        conflict: null,
      });
      expect((await readCrStateView(cr.id))?.state.park?.recordIds).toEqual([refused, review]);
      expect(snapshot?.problem?.reviews).toEqual([
        { activityType: 'cr_reviewer', activityRecordId: review, lists: [CONFLICT] },
      ]);
    });

    // A phase's own step parks as the workflow's event, with no phase on it (merge-conflict-with-main
    // 4.6: a redo of the implementation whose update conflicted is refused at the phase's first
    // step): the canonical checkpoint owns the phase, and its record binds the merge conflict.
    it('refused inside a phase, its old park naming no phase: the checkpoint names its owner', async () => {
      const cr = await seedChangeRequest(h, { status: 'implementation' });
      const refused = seedRecord(h, cr.id, 'phase_planner', {
        status: 'failed',
        errorMessage: REASON,
        createdAt: ago(5),
      });
      const row = h.store.activityRecords.get(refused);
      const phaseId = randomUUID();
      h.store.implementationPhases.set(phaseId, {
        id: phaseId,
        changeRequestId: cr.id,
        phaseNumber: 1,
        phaseName: 'The conflicted implementation',
        description: null,
        status: 'blocked',
        commitSha: null,
      });
      if (row)
        h.store.activityRecords.set(refused, {
          ...row,
          phaseId,
          inputData: {
            ...row.inputData,
            stepKey: 'phase-1--default-phase-0--phase_planner/cycle-1',
          },
        });
      const merge = await getBaseConflicts().open(
        { ...found(cr.id, 'phase_planner'), source: 'redo' },
        ITEMS,
        refused,
      );
      await setCrFixtureStatus(h.store, cr.id, 'blocked', `step 0 blocked: ${REASON}`);
      event(h, cr.id, 'cr.blocked', later(2), {
        stepIndex: 0,
        activityType: 'phase_planner',
        blockKind: 'error',
        reason: REASON,
      });

      // The historical event omitted its phase; the current checkpoint names the exact owner.
      setProjectedControlFixture(h.store, cr.id, {
        status: 'blocked',
        phaseId,
        stepIndex: 0,
        activityType: 'phase_planner',
        park: { kind: 'error', reason: REASON, recordIds: [refused] },
      });
      const snapshot = await getCrSnapshotService().getSnapshot(cr.id, null);
      expect(snapshot?.projection.state.position).toMatchObject({
        crStepKey: 'cr/default-cr-9',
        phaseId,
        phaseStepKey: `phase:${phaseId}/default-phase-0`,
      });
      expect(snapshot?.problem).toMatchObject({
        reason: REASON,
        activityType: 'phase_planner',
        activityRecordId: refused,
        overridable: false,
      });
      expect(snapshot?.problem?.conflict?.id).toBe(merge.id);
    });
  });

  it('a CR whose workflow failed', async () => {
    const cr = await seedChangeRequest(h, { status: 'implementation' });
    seedRecord(h, cr.id, 'developer', { status: 'failed', errorMessage: 'agent crashed' });
    await setCrFixtureStatus(h.store, cr.id, 'failed', 'release plan has no phases');
    event(h, cr.id, 'cr.workflow.failed', '2026-10-08T00:55:00Z', {
      error: 'release plan has no phases',
    });

    const snapshot = await fixtureSnapshot(cr.id, null);
    await expect(failureView(snapshot)).toMatchFileSnapshot('../fixtures/snapshots/failed-cr.json');
  });
});
