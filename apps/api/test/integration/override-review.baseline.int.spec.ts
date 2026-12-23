// Review overrides retain the person's override.md — in Rogo's store and the worktree, never a
// commit (_plans/cr-lands-as-one-commit.md D5) — and audit fact. Their typed input
// binds to an explicit projected exhausted gate; crash, delivery, human-wait and conflict parks
// remain refused. Historical event rows exercise attribution without owning current progress.

import { randomUUID } from 'node:crypto';
import { type CrProgressState, type CrStatePark, crStateInputSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  crDocsDirRel,
  OVERRIDE_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import type {
  CrStatus,
  PhaseStatus,
  WorkflowEventType,
} from '../../src/change-requests/core/domain/workflow.js';
import { type ParkState, parkPolicy } from '../../src/change-requests/core/next-actions/park.js';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { getReviewFollowUps } from '../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import { overrideReview } from '../../src/change-requests/features/override-review.js';
import { problemOf } from '../../src/shared/core/domain/problem.js';
import { fakeCrEvidenceRows } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import type { FakeReviewFollowUps } from '../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import type { FakeCommit } from '../../src/shared/core/ports/__fakes__/store/git.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import {
  installCrFixture,
  materializeCrFixture,
  placeFixtureAttempts,
} from '../_helpers/projected-cr-fixture.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON_SUB = 'ada@example.com';
const PERSON = { 'x-test-user': PERSON_SUB };
const SYSTEM_NAME = 'Override bot';
const SYSTEM = { 'x-test-user': 'override-client@clients' };
const UNREGISTERED = { 'x-test-user': 'nobody-client@clients' };
const UNKNOWN_CR = '00000000-0000-4000-8000-0000000000ff';
const PHASE_ID = 'phase-1';
const REASON = 'the reviewer counted _rogo/ records as product code';

// Stuck-gates Phase B.3: pin the existing consumer policy before changing the producer of
// allowedInputs. In particular, a stored crash with stale override permission is currently
// offered as overridable; Phase 2 repairs the stored permission, not this reader's answer.
interface ParkPolicyBaseline {
  name: string;
  kind: CrStatePark['kind'];
  cause: CrStatePark['cause'];
  allowedInputs: CrStatePark['allowedInputs'];
  policy: string[];
  overridable: boolean | null;
  closer?: boolean;
}

const PARK_POLICY_BASELINE: ParkPolicyBaseline[] = [
  {
    name: 'error / work',
    kind: 'error',
    cause: { kind: 'work', code: 'step_failed' },
    allowedInputs: ['resume', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'error / interrupted',
    kind: 'error',
    cause: { kind: 'system', code: 'lease_lost' },
    allowedInputs: ['resume', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'gate / crash with stale override',
    kind: 'gate_blocked',
    cause: { kind: 'infrastructure', code: 'step_failed' },
    allowedInputs: ['resume', 'override', 'redo'],
    policy: ['resume', 'override', 'redo'],
    overridable: true,
  },
  {
    name: 'gate / not converging (CR-21)',
    kind: 'gate_blocked',
    cause: { kind: 'person', code: 'not_converging' },
    allowedInputs: ['resume', 'override', 'redo'],
    policy: ['resume', 'override', 'redo'],
    overridable: true,
  },
  {
    name: 'gate / base check with stale override',
    kind: 'gate_blocked',
    cause: { kind: 'validation', code: 'base_conflict' },
    allowedInputs: ['resume', 'override', 'redo'],
    policy: ['redo'],
    overridable: false,
  },
  {
    name: 'no verdict',
    kind: 'no_verdict',
    cause: { kind: 'work', code: 'no_verdict' },
    allowedInputs: ['resume', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'exhausted / review',
    kind: 'exhausted',
    cause: { kind: 'work', code: 'exhausted' },
    allowedInputs: ['grant_rounds', 'override', 'redo'],
    policy: ['grant_rounds', 'override', 'redo'],
    overridable: true,
  },
  {
    name: 'exhausted / checks',
    kind: 'exhausted',
    cause: { kind: 'validation', code: 'checks' },
    allowedInputs: ['grant_rounds', 'override', 'redo'],
    policy: ['grant_rounds', 'override', 'redo'],
    overridable: true,
  },
  {
    name: 'session cap',
    kind: 'session_cap',
    cause: { kind: 'work', code: 'max_turns' },
    allowedInputs: ['resume', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'closer / readable',
    kind: 'closer',
    cause: { kind: 'work', code: 'closer' },
    allowedInputs: ['resume', 'override', 'redo'],
    policy: ['resume', 'override', 'redo'],
    overridable: true,
    closer: true,
  },
  {
    name: 'closer / unreadable',
    kind: 'closer',
    cause: { kind: 'work', code: 'closer' },
    allowedInputs: ['resume', 'override', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'environment',
    kind: 'environment',
    cause: { kind: 'infrastructure', code: 'environment' },
    allowedInputs: ['resume', 'redo'],
    policy: ['resume', 'redo'],
    overridable: false,
  },
  {
    name: 'step in',
    kind: 'stepped_in',
    cause: { kind: 'person', code: 'stepped_in' },
    allowedInputs: ['carry_on', 'redo'],
    policy: ['carry_on', 'redo'],
    overridable: null,
  },
  {
    name: 'verdict wait',
    kind: 'verdict_wait',
    cause: { kind: 'person', code: 'verdict_wait' },
    allowedInputs: ['verdict', 'redo'],
    policy: ['redo'],
    overridable: null,
  },
  {
    name: 'ask wait',
    kind: 'ask_wait',
    cause: { kind: 'person', code: 'ask_wait' },
    allowedInputs: ['ask_answer', 'redo'],
    policy: ['redo'],
    overridable: null,
  },
  {
    name: 'stop point',
    kind: 'stop_point',
    cause: { kind: 'person', code: 'stop_point' },
    allowedInputs: ['stop_release', 'redo'],
    policy: ['stop_release', 'redo'],
    overridable: null,
  },
  {
    name: 'preview wait',
    kind: 'preview_wait',
    cause: { kind: 'system', code: 'preview_wait' },
    allowedInputs: ['preview_available', 'redo'],
    policy: ['redo'],
    overridable: null,
  },
];

describe('park policy and problem.overridable — stuck-gates baseline B.3', () => {
  it.each(PARK_POLICY_BASELINE)('$name', (row) => {
    const { view } = materializeCrFixture({ crId: 'cr-policy-baseline', status: 'blocked' });
    const park: CrStatePark = {
      id: 'park-policy-baseline',
      kind: row.kind,
      cause: row.cause,
      stepKey: 'cr/default-cr-3',
      cycle: 2,
      recordIds: [],
      reasonRef: null,
      since: '2026-11-10T09:00:00.000Z',
      allowedInputs: row.allowedInputs,
      sourceRef: null,
    };
    view.state.park = park;
    view.parkedGate = {
      producer: 'solution_architect',
      phaseId: null,
      stepIndex: 3,
      activityRecordIds: [],
      reason: row.name,
      ...(row.closer === true && {
        closer: { activityRecordId: 'closer-record', steps: [], statusesReadable: false },
      }),
    };
    const state: ParkState = {
      changeRequestId: view.state.crId,
      generation: view.state.generation,
      park,
      gate: {
        producer: 'solution_architect',
        phaseId: null,
        stepIndex: 3,
        closer: row.closer === true,
      },
      redo: { activityType: 'solution_architect', phaseId: null, label: 'Design', drops: null },
      stepInId: 'step-in-baseline',
    };
    expect(parkPolicy(state)).toEqual(row.policy);
    const problem = problemOf({ view, records: [], baseConflict: null });
    expect(problem === null ? null : problem.overridable).toBe(row.overridable);
  });
});

// What the running workflow reports it is parked on (`getStatus().parkedGate`).
interface LiveGate {
  stepIndex: number;
  phaseId: string | null;
  producer: string;
  activityRecordIds: string[];
}

// ── fixtures ──────────────────────────────────────────────────────────────

// One clock for every row a fixture writes, a second apart in the order they are written, so a
// record, an exhaustion, a status change and a park happen in the order the workflow does them.
let clock = 0;
function tick(): Date {
  clock += 1000;
  return new Date(clock);
}

// A change request at `status`: a draft stays one; any other is started and its row forced to
// `status` (a park then moves it to `blocked` the workflow's way).
async function crAt(h: TestHarness, status: CrStatus): Promise<string> {
  const res = await request(h.app)
    .post('/api/dev/change-requests')
    .set(PERSON)
    .send({
      repositoryId: TEST_IDS.repositoryId,
      title: `an override at ${status}`,
      requirements: 'r',
    });
  expect(res.status).toBe(201);
  const id = res.body.data.id as string;
  if (status === 'draft') return id;
  const started = await request(h.app).post(`/api/change-requests/${id}/start`).set(PERSON);
  expect(started.status).toBe(202);
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, { ...cr, status });
  installCrFixture(h.store, { crId: id, status, definition: h.store.crDefinitions.get(id) });
  return id;
}

// An exhausted gate's attempts, placed in the park's round, where its records are read
// (one-cr-store 8.4).
// Any other record the fixture placed there is not the gate's: it ran nowhere the gate names.
function placeGateRecords(h: TestHarness, state: CrProgressState, ids: readonly string[]): void {
  const park = state.park;
  if (park?.kind !== 'exhausted') return;
  const path = park.stepKey.startsWith('cr/') ? park.stepKey.slice(3) : null;
  for (const [recordId, placement] of h.store.attemptPlacements)
    if (
      h.store.activityRecords.get(recordId)?.changeRequestId === state.crId &&
      placement.stepKey === path &&
      !ids.includes(recordId)
    )
      h.store.attemptPlacements.delete(recordId);
  placeFixtureAttempts(
    h.store,
    state,
    ids.map((recordId) => ({ key: park.stepKey, recordId, cycle: park.cycle })),
  );
}

// The running workflow's answer to `getStatus`.
function live(h: TestHarness, id: string, gate: LiveGate | null): void {
  const status = h.store.changeRequests.get(id)?.status ?? 'draft';
  const { projection } = installCrFixture(h.store, {
    crId: id,
    status,
    definition: h.store.crDefinitions.get(id),
    records: [...h.store.activityRecords.values()].filter((row) => row.changeRequestId === id),
    events: h.store.eventLog.filter((row) => row.changeRequestId === id),
    phases: [...h.store.implementationPhases.values()].filter((row) => row.changeRequestId === id),
    tickets: [...h.store.interactiveTickets.values()].filter(
      (row) => row.changeRequestId === id && row.status === 'pending',
    ),
  });
  const lastBlock = h.store.eventLog.findLast(
    (row) => row.changeRequestId === id && row.eventType === 'cr.blocked',
  );
  const reason = lastBlock?.eventData['reason'];
  if (gate !== null) {
    if (projection.state.park === null) {
      setProjectedControlFixture(h.store, id, {
        status,
        stepIndex: gate.stepIndex,
        phaseId: gate.phaseId,
        park: { kind: 'gate_blocked', recordIds: gate.activityRecordIds },
      });
      return;
    }

    projection.state.park.kind =
      typeof reason === 'string' && reason.startsWith('gate cycle:') ? 'exhausted' : 'gate_blocked';
    projection.state.park.allowedInputs =
      projection.state.park.kind === 'exhausted'
        ? ['grant_rounds', 'override', 'redo']
        : ['resume', 'redo'];
    placeGateRecords(h, projection.state, gate.activityRecordIds);
  } else if (status === 'blocked') {
    const park = projection.state.park;
    if (park !== null) {
      park.kind = 'verdict_wait';
      park.allowedInputs = ['verdict', 'redo', 'cancel'];
    }
  }
}

// An event row as the archiver keeps it: a phase event's phase in `entityId`.
function event(
  h: TestHarness,
  crId: string,
  eventType: WorkflowEventType,
  at: Date,
  eventData: Record<string, unknown>,
  phaseId: string | null = null,
): void {
  h.store.eventLog.push({
    id: randomUUID(),
    eventType,
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt: at,
    entityType: 'change_request',
    entityId: phaseId ?? crId,
    eventData,
    createdAt: at,
  });
}

// An activity record as the executor files it: under its step key, with its gate round.
function record(
  h: TestHarness,
  crId: string,
  id: string,
  activityType: string,
  o: {
    stepKey?: string;
    cycle?: number;
    phaseId?: string;
    status?: string;
    errorMessage?: string;
    deliveryError?: string;
    decision?: 'approved' | 'rejected';
  },
): void {
  const at = tick();
  h.store.activityRecords.set(id, {
    id,
    changeRequestId: crId,
    phaseId: o.phaseId ?? null,
    activityType,
    agentId: null,
    status: o.status ?? 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      activityType,
      ...(o.stepKey !== undefined && { stepKey: o.stepKey }),
      ...(o.cycle !== undefined && { parameters: { cycle: o.cycle } }),
    },
    outputData: o.decision === undefined ? null : { decision: o.decision },
    errorMessage: o.errorMessage ?? null,
    deliveryError: o.deliveryError ?? null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  });
}

function phaseAt(h: TestHarness, crId: string, status: PhaseStatus): void {
  h.store.implementationPhases.set(PHASE_ID, {
    id: PHASE_ID,
    changeRequestId: crId,
    phaseNumber: 1,
    phaseName: 'P1 — the ledger',
    status,
    description: null,
    commitSha: null,
  });
}

// A status change as the state service stores it: the row, and its `cr.state.changed`.
function transition(h: TestHarness, crId: string, toStatus: CrStatus, reason: string): void {
  const cr = h.store.changeRequests.get(crId);
  if (cr === undefined) throw new Error('no CR');
  const at = tick();
  h.store.changeRequests.set(crId, { ...cr, status: toStatus, updatedAt: at });
  event(h, crId, 'cr.state.changed', at, { fromStatus: cr.status, toStatus, reason });
}

// The workflow's `park`: the status write first (`transitionTo`), then `cr.blocked`.
function park(
  h: TestHarness,
  crId: string,
  data: {
    stepIndex: number;
    activityType: string | null;
    reason: string;
    gate?: { phaseId: string | null; producer: string };
  },
): void {
  transition(h, crId, 'blocked', `step ${String(data.stepIndex)} blocked: ${data.reason}`);
  event(h, crId, 'cr.blocked', tick(), {
    stepIndex: data.stepIndex,
    activityType: data.activityType,
    blockKind: 'error',
    reason: data.reason,
    ...(data.gate !== undefined && { gate: data.gate }),
  });
}

// `finishExhaustedGate`'s event, right before its park.
function exhausted(
  h: TestHarness,
  crId: string,
  data: { producer: string; validators: string[] },
  phaseId: string | null = null,
): void {
  event(
    h,
    crId,
    'cr.gate.max_cycles',
    tick(),
    {
      producer: data.producer,
      validators: data.validators,
      accumulated: [],
      passed: false,
      mustFixOutstanding: true,
    },
    phaseId,
  );
}

// ── the design review gate (CR step 3) that ran out of its cycles ──────────

// The step key a record of the design review gate (CR step 3) is filed under.
function designKey(activityType: string, cycle: number): string {
  return `default-cr-3--${activityType}/cycle-${String(cycle)}`;
}

// The step key a record of phase 1's code review gate (phase step 2) is filed under.
function codeReviewKey(activityType: string, cycle: number): string {
  return `phase-1--default-phase-2--${activityType}/cycle-${String(cycle)}`;
}

const DESIGN_EXHAUSTED = 'gate cycle: 2 cycles exhausted with must-fix comments outstanding';

// Two rounds of an L2 design review: both reviewers rejected in round 1, the architect revised
// under round 2, both rejected again. A record of the gate without a step key (before the step
// trail) and one of an earlier run of the gate (not among its record ids) ride along.
function parkDesignExhausted(h: TestHarness, id: string): LiveGate {
  const k = designKey;
  record(h, id, 'rec-earlier', 'design_review_l2', {
    stepKey: k('design_review_l2', 3),
    cycle: 3,
    decision: 'rejected',
  });
  record(h, id, 'rec-untracked', 'design_review_ops', { decision: 'rejected' });
  record(h, id, 'rec-l2-1', 'design_review_l2', {
    stepKey: k('design_review_l2', 1),
    cycle: 1,
    decision: 'rejected',
  });
  record(h, id, 'rec-sec-1', 'design_review_security', {
    stepKey: k('design_review_security', 1),
    cycle: 1,
    decision: 'rejected',
  });
  record(h, id, 'rec-sa-2', 'solution_architect', {
    stepKey: k('solution_architect', 2),
    cycle: 2,
  });
  record(h, id, 'rec-l2-2', 'design_review_l2', {
    stepKey: k('design_review_l2', 2),
    cycle: 2,
    decision: 'rejected',
  });
  record(h, id, 'rec-sec-2', 'design_review_security', {
    stepKey: k('design_review_security', 2),
    cycle: 2,
    decision: 'rejected',
  });
  exhausted(h, id, {
    producer: 'solution_architect',
    validators: ['design_review_l2', 'design_review_security'],
  });
  park(h, id, {
    stepIndex: 3,
    activityType: null,
    reason: DESIGN_EXHAUSTED,
    gate: { phaseId: null, producer: 'solution_architect' },
  });
  return {
    stepIndex: 3,
    phaseId: null,
    producer: 'solution_architect',
    activityRecordIds: [
      'rec-untracked',
      'rec-l2-1',
      'rec-sec-1',
      'rec-sa-2',
      'rec-l2-2',
      'rec-sec-2',
    ],
  };
}

// A park of the design review gate that is not its exhaustion: the gate named, no
// `cr.gate.max_cycles` before it.
function parkDesignGate(
  h: TestHarness,
  id: string,
  reason: string,
  rec: Parameters<typeof record>[4],
): LiveGate {
  record(h, id, 'rec-l1', 'design_review_l1', {
    stepKey: 'default-cr-3--design_review_l1/cycle-1',
    cycle: 1,
    ...rec,
  });
  park(h, id, {
    stepIndex: 3,
    activityType: null,
    reason,
    gate: { phaseId: null, producer: 'solution_architect' },
  });
  return {
    stepIndex: 3,
    phaseId: null,
    producer: 'solution_architect',
    activityRecordIds: ['rec-l1'],
  };
}

// A merge conflict with the target branch, found by `activityType`'s check
// (_plans/merge-conflict-with-main.md), refusing record `recordId`.
async function openMergeConflict(
  crId: string,
  activityType: string,
  recordId: string,
): Promise<void> {
  await getBaseConflicts().open(
    {
      changeRequestId: crId,
      source: 'check',
      redoRequestId: null,
      activityType,
      targetBranch: 'develop',
      targetSha: 't'.repeat(40),
      oursSha: 'o'.repeat(40),
      commits: [{ sha: 'c'.repeat(40), subject: 'fix(web): the picker the other way' }],
      commitsTotal: 1,
      files: ['src/picker.ts'],
    },
    [
      {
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
      },
    ],
    recordId,
  );
}

const CONFLICT_REASON = 'Merge conflict with develop in src/picker.ts';

// ── observation ───────────────────────────────────────────────────────────

function commits(h: TestHarness): FakeCommit[] {
  const bySha = new Map<string, FakeCommit>();
  for (const wt of [...h.store.worktrees.values(), ...h.store.worktreesByPath.values()]) {
    for (const c of wt.commits) bySha.set(c.sha, c);
  }
  return [...bySha.values()];
}

function errorBody(code: string, message: string) {
  return { error: { code, message, correlationId: expect.any(String) } };
}

function refusedBody(id: string, reason: string) {
  return errorBody('CR_NOT_CONTROLLABLE', `CR ${id} cannot be controlled: ${reason}`);
}

// What a commit carries, as the override authored it: the CR folder is the store's export, with no
// `state.json` or `.retained/` beside it (one-cr-store 9.5) — a delivery commits its own files only.
function authoredCommit(h: TestHarness, id: string, commit: FakeCommit) {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  const directory = crDocsDirRel(cr.crNumber, cr.slug);
  expect(
    commit.paths.filter(
      (file) => file === `${directory}/state.json` || file.startsWith(`${directory}/.retained/`),
    ),
  ).toEqual([]);
  return { message: commit.message, author: commit.author, paths: commit.paths };
}

// The call, with what the setup did forgotten; `made()` is the commits the call made (none, since
// an override is not a commit any more), `stored()` the override.md revisions it put in the store.
async function override(h: TestHarness, id: string, body: object | null = null, who = PERSON) {
  h.store.sentSignals.length = 0;
  h.store.sentUpdates.length = 0;
  h.store.cancelledWorkflows.clear();
  h.store.publishedEvents.length = 0;
  h.audit.clear();
  const before = new Set(commits(h).map((c) => c.sha));
  const storedBefore = new Set(h.store.producedDocumentRevisions.keys());
  const status = h.store.changeRequests.get(id)?.status;
  const res = await request(h.app)
    .post(`/api/change-requests/${id}/override-review`)
    .set(who)
    .send(body ?? { reason: REASON });
  return {
    res,
    status,
    made: () =>
      commits(h)
        .filter((c) => !before.has(c.sha))
        .map((commit) => authoredCommit(h, id, commit)),
    stored: () => storedOverrides(h, id, storedBefore),
  };
}

// The override.md paths written into the store since `before`, in the order they were written.
function storedOverrides(h: TestHarness, id: string, before: ReadonlySet<string>): string[] {
  return [...h.store.producedDocumentRevisions.entries()]
    .filter(
      ([key, revision]) =>
        !before.has(key) && revision.changeRequestId === id && revision.path.endsWith(OVERRIDE_MD),
    )
    .map(([, revision]) => revision.path);
}

type Called = Awaited<ReturnType<typeof override>>;

// Refused: nothing committed or recorded, signalled, cancelled, published or audited; the row as
// it was.
function nothingDone(h: TestHarness, id: string, called: Called): void {
  expect(called.made()).toEqual([]);
  expect(called.stored()).toEqual([]);
  expect(h.store.sentSignals).toEqual([]);
  expect([...h.store.cancelledWorkflows]).toEqual([]);
  expect(h.store.publishedEvents).toEqual([]);
  expect(h.audit.events).toEqual([]);
  expect(h.store.changeRequests.get(id)?.status).toBe(called.status);
}

function expectOverrideInput(
  h: TestHarness,
  id: string,
  data: { by: string; reason: string },
): void {
  expect(h.store.sentSignals).toEqual([]);
  expect(h.store.sentUpdates).toHaveLength(1);
  expect(h.store.sentUpdates[0]).toMatchObject({
    workflowId: `cr-${id}`,
    update: 'crInput',
    args: [
      {
        kind: 'override',
        by: data.by,
        reasonRef: { kind: 'produced_document', id: expect.any(String) },
      },
    ],
  });
  const input = crStateInputSchema.parse(h.store.sentUpdates[0]?.args[0]);
  if (input.kind !== 'override') throw new Error('expected override input');
  expect(fakeCrEvidenceRows(h.store).get(input.reasonRef.id)?.payload).toMatchObject(data);
}

function overrideMd(by: string, reason: string): string {
  return [
    '# Review overridden',
    '',
    `- by: ${by}`,
    '- at: <at>',
    '',
    "The reviewer's verdict in this folder stands as given. The gate it parked was",
    'passed by hand; this says who passed it, and why.',
    '',
    '## Reason',
    '',
    reason,
    '',
  ].join('\n');
}

// The override.md as Rogo's store holds it: the worktree carries the same bytes, and git none.
async function recordedOverride(h: TestHarness, id: string, rel: string): Promise<string> {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  const git = getGitService() as FakeGitService;
  const worktree = await git.resolveWorktreePath(cr.repositoryId, id);
  const file = (await getProducedDocumentRepository().latest(id, rel))?.content ?? null;
  if (file === null) throw new Error(`${rel} was not recorded`);
  expect(git.worktreeFile(worktree, rel)).toBe(file);
  expect(await git.readCommittedFile(worktree, rel)).toBeNull();
  expect(file).toMatch(/^- at: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/m);
  return file.replace(/^- at: .*$/m, '- at: <at>');
}

function overrideRel(h: TestHarness, id: string, stepKey: string): string {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  return stepFileRel(cr.crNumber, cr.slug, stepKey, OVERRIDE_MD);
}

describe('override-review — baseline (jev Phase 0.2)', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    clock = Date.now();
    await h.systems.add({
      name: SYSTEM_NAME,
      auth0ClientId: 'override-client',
      customerId: TEST_IDS.customerId,
      createdBy: 'ops@example.com',
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('CR-21: a not-converging park at round 2 of 10 accepts an override', async () => {
    const id = await crAt(h, 'design_review');
    live(h, id, parkDesignExhausted(h, id));
    const state = h.store.crProjections.get(id)?.state;
    if (state?.park == null) throw new Error('no parked fixture');
    state.park.kind = 'gate_blocked';
    state.park.cause = { kind: 'person', code: 'not_converging' };
    state.park.cycle = 2;
    state.park.allowedInputs = ['resume', 'override', 'redo'];
    const gate = new Map(Object.entries(state.gates)).get(state.park.stepKey);
    if (gate === undefined) throw new Error('no gate fixture');
    gate.roundAllowance = 10;
    gate.reviewRounds = 2;
    gate.at = 'revise';
    state.position.gateAt = 'revise';
    state.position.cycle = 2;
    gate.outcome = 'open';
    const review = h.store.activityRecords.get('rec-l2-2');
    if (review === undefined) throw new Error('no reviewer fixture');
    review.outputData = {
      contractId: 'design_review@1',
      payload: {
        verdict: 'revise',
        revisionId: 1,
        comments: [
          {
            id: 'c1',
            doc: 'design.md',
            sectionId: 'design#approach',
            kind: 'must_fix',
            comment: ['The runner reaches the host.'],
            toHold: 'Confine the runner to its lease.',
          },
        ],
      },
    };
    expect((await getCrSnapshotService().getSnapshot(id, null))?.problem?.overridable).toBe(true);
    const called = await override(h, id);
    expect(called.res.status).toBe(202);
    expectOverrideInput(h, id, { by: PERSON_SUB, reason: REASON });
    expect((getReviewFollowUps() as FakeReviewFollowUps).filed).toEqual([
      expect.objectContaining({
        stepId: 'default-cr-3',
        ref: 'c1.r2',
        origin: 'person_override',
        text: 'The runner reaches the host.',
      }),
    ]);
  });

  // ── accepted: a gate that ran out of cycles ───────────────────────────────

  describe('accepted — a review gate that ran out of cycles', () => {
    it('a CR gate: override.md beside each last-cycle verdict, then the signal, then the fact', async () => {
      const id = await crAt(h, 'design_review');
      const gate = parkDesignExhausted(h, id);
      live(h, id, gate);
      const snapshot = await getCrSnapshotService().getSnapshot(id, null);
      expect(snapshot?.problem).toMatchObject({ kind: 'blocked', overridable: true });

      const called = await override(h, id);
      const l2 = overrideRel(h, id, 'default-cr-3--design_review_l2/cycle-2');
      const security = overrideRel(h, id, 'default-cr-3--design_review_security/cycle-2');
      expect(called.res.status).toBe(202);
      expect(called.res.body).toEqual({
        data: { workflowId: `cr-${id}`, stepIndex: 3, phaseId: null, recorded: [l2, security] },
      });
      // One override.md per reviewer, in the store and the worktree; not one commit.
      expect(called.stored()).toEqual([l2, security]);
      expect(called.made()).toEqual([]);
      expect(await recordedOverride(h, id, l2)).toBe(overrideMd(PERSON_SUB, REASON));
      expect(await recordedOverride(h, id, security)).toBe(overrideMd(PERSON_SUB, REASON));
      expectOverrideInput(h, id, { by: PERSON_SUB, reason: REASON });
      expect([...h.store.cancelledWorkflows]).toEqual([]);
      // `cr.gate.overridden` is the workflow's to publish.
      expect(h.store.publishedEvents).toEqual([]);
      expect(h.audit.events).toEqual([
        {
          type: 'cr.control_requested',
          subject: { changeRequestId: id },
          payload: { action: 'override_review', by: PERSON_SUB, reason: REASON },
        },
      ]);
      // The status flip is the workflow's, over `cr.state.changed`.
      expect(h.store.changeRequests.get(id)?.status).toBe('blocked');
    });

    it('a phase gate: the code review of phase 1, its last cycle only', async () => {
      const id = await crAt(h, 'implementation');
      phaseAt(h, id, 'blocked');
      const k = codeReviewKey;
      const ids: string[] = [];
      for (const cycle of [1, 2, 3]) {
        if (cycle > 1) {
          const dev = `rec-dev-${String(cycle)}`;
          record(h, id, dev, 'developer', {
            stepKey: k('developer', cycle),
            cycle,
            phaseId: PHASE_ID,
          });
          ids.push(dev);
        }
        for (const type of ['local_verification', 'code_review_l1']) {
          const rec = `rec-${type}-${String(cycle)}`;
          record(h, id, rec, type, {
            stepKey: k(type, cycle),
            cycle,
            phaseId: PHASE_ID,
            decision: type === 'code_review_l1' ? 'rejected' : 'approved',
          });
          ids.push(rec);
        }
      }
      exhausted(
        h,
        id,
        { producer: 'developer', validators: ['code_review_l1', 'local_verification'] },
        PHASE_ID,
      );
      park(h, id, {
        stepIndex: 2,
        activityType: null,
        reason: 'gate cycle: 3 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: PHASE_ID, producer: 'developer' },
      });
      live(h, id, {
        stepIndex: 2,
        phaseId: PHASE_ID,
        producer: 'developer',
        activityRecordIds: ids,
      });

      const called = await override(h, id);
      const verification = overrideRel(h, id, k('local_verification', 3));
      const review = overrideRel(h, id, k('code_review_l1', 3));
      expect(called.res.status).toBe(202);
      expect(called.res.body).toEqual({
        data: {
          workflowId: `cr-${id}`,
          stepIndex: 2,
          phaseId: PHASE_ID,
          recorded: [verification, review],
        },
      });
      expect(called.stored()).toEqual([verification, review]);
      expect(called.made()).toEqual([]);
      expect(await recordedOverride(h, id, review)).toBe(overrideMd(PERSON_SUB, REASON));
      expectOverrideInput(h, id, { by: PERSON_SUB, reason: REASON });
      expect(h.audit.events).toEqual([
        {
          type: 'cr.control_requested',
          subject: { changeRequestId: id },
          payload: { action: 'override_review', by: PERSON_SUB, reason: REASON },
        },
      ]);
    });

    it('a gate whose records carry no step key records nothing and still signals', async () => {
      const id = await crAt(h, 'final_review');
      record(h, id, 'rec-cr', 'cr_reviewer', { decision: 'rejected' });
      exhausted(h, id, { producer: 'cr_reviewer', validators: ['cr_reviewer'] });
      park(h, id, {
        stepIndex: 10,
        activityType: null,
        reason: 'gate cycle: 1 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });
      live(h, id, {
        stepIndex: 10,
        phaseId: null,
        producer: 'cr_reviewer',
        activityRecordIds: ['rec-cr'],
      });

      const called = await override(h, id);
      expect(called.res.status).toBe(202);
      expect(called.res.body).toEqual({
        data: { workflowId: `cr-${id}`, stepIndex: 10, phaseId: null, recorded: [] },
      });
      expect(called.made()).toEqual([]);
      expect(called.stored()).toEqual([]);
      expectOverrideInput(h, id, { by: PERSON_SUB, reason: REASON });
      expect(h.audit.events.map((e) => e.payload)).toEqual([
        { action: 'override_review', by: PERSON_SUB, reason: REASON },
      ]);
    });

    // The reason is the person's text: the audit fact carries it scrubbed (`personText`), the
    // signal and the recorded override.md carry it as given.
    it('a secret in the reason: scrubbed on the audit fact only', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      const secret = `see ghp_${'a'.repeat(36)} for the log`;

      const called = await override(h, id, { reason: secret });
      expect(called.res.status).toBe(202);
      expectOverrideInput(h, id, { by: PERSON_SUB, reason: secret });
      const l2 = overrideRel(h, id, 'default-cr-3--design_review_l2/cycle-2');
      expect(await recordedOverride(h, id, l2)).toBe(overrideMd(PERSON_SUB, secret));
      expect(h.audit.events.map((e) => e.payload)).toEqual([
        { action: 'override_review', by: PERSON_SUB, reason: 'see [REDACTED] for the log' },
      ]);
    });

    // The schema trims; the trimmed reason is what is recorded and sent.
    it('a padded reason is trimmed before anything sees it', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      const called = await override(h, id, { reason: `  ${REASON}  ` });
      expect(called.res.status).toBe(202);
      expectOverrideInput(h, id, { by: PERSON_SUB, reason: REASON });
      expect(h.audit.events.map((e) => e.payload)).toEqual([
        { action: 'override_review', by: PERSON_SUB, reason: REASON },
      ]);
    });
  });

  // The route always names its caller; a direct call with no user is recorded as `unknown`. Nothing
  // is committed, so there is no commit author to fall back to Rogo.
  it('called directly with no user: by unknown, nothing committed', async () => {
    const id = await crAt(h, 'design_review');
    live(h, id, parkDesignExhausted(h, id));
    h.audit.clear();
    const before = new Set(commits(h).map((c) => c.sha));

    const l2 = overrideRel(h, id, designKey('design_review_l2', 2));
    const security = overrideRel(h, id, designKey('design_review_security', 2));
    await expect(overrideReview(id, REASON, null)).resolves.toEqual({
      workflowId: `cr-${id}`,
      stepIndex: 3,
      phaseId: null,
      recorded: [l2, security],
    });
    expect(commits(h).filter((c) => !before.has(c.sha))).toEqual([]);
    expect(await recordedOverride(h, id, security)).toBe(overrideMd('unknown', REASON));
    expect(await recordedOverride(h, id, l2)).toBe(overrideMd('unknown', REASON));
    expectOverrideInput(h, id, { by: 'unknown', reason: REASON });
    expect(h.audit.events).toEqual([
      {
        type: 'cr.control_requested',
        subject: { changeRequestId: id },
        payload: { action: 'override_review', by: 'unknown', reason: REASON },
      },
    ]);
  });

  // ── refused: parked on a review gate, but not one that ran out of cycles ──

  describe('refused — 409 parked-without-an-exhausted-review', () => {
    const NOT_EXHAUSTED = 'parked-without-an-exhausted-review';

    it('a gate parked by a post-run delivery failure', async () => {
      const id = await crAt(h, 'design_review');
      const reason =
        'post-run: push failed: fatal: unable to access github.com: gnutls_handshake() failed';
      live(
        h,
        id,
        parkDesignGate(h, id, reason, {
          decision: 'approved',
          deliveryError: reason,
        }),
      );
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    it('a gate parked by a reviewer that produced no verdict (a crash, a timeout)', async () => {
      const id = await crAt(h, 'design_review');
      live(
        h,
        id,
        parkDesignGate(
          h,
          id,
          'design_review_l1 produced no verdict: activity timed out after 1800s',
          { status: 'failed', errorMessage: 'activity timed out after 1800s' },
        ),
      );
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    it('a gate parked by a spent session cap', async () => {
      const id = await crAt(h, 'design_review');
      live(
        h,
        id,
        parkDesignGate(h, id, 'session capped (max_turns)', {
          status: 'blocked',
          errorMessage: 'session capped (max_turns)',
        }),
      );
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    it('an exhausted gate parked again by a crash: the newest park decides', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      const priorGate = h.store.crProjections.get(id)?.state.gates['cr/default-cr-3'];
      if (priorGate === undefined) throw new Error('no exhausted gate fixture');
      // The already charged cycle-2 reviewer is interrupted and parks again. Its counters and
      // history survive; the newer crash park does not inherit the earlier override permission.
      transition(h, id, 'design_review', 'resume from block');
      record(h, id, 'rec-l2-rerun', 'design_review_l2', {
        stepKey: 'default-cr-3--design_review_l2/cycle-2',
        cycle: 2,
        status: 'failed',
        errorMessage: 'no submit',
      });
      park(h, id, {
        stepIndex: 3,
        activityType: null,
        reason: 'design_review_l2 produced no verdict: no submit',
        gate: { phaseId: null, producer: 'solution_architect' },
      });
      const current = setProjectedControlFixture(h.store, id, {
        status: 'blocked',
        stepIndex: 3,
        cycle: 2,
        activityType: 'design_review_l2',
        park: {
          kind: 'gate_blocked',
          reason: 'design_review_l2 produced no verdict: no submit',
          recordIds: ['rec-l2-rerun'],
        },
      });
      const currentGate = new Map(Object.entries(current.gates)).get('cr/default-cr-3');
      if (currentGate === undefined) throw new Error('no crashed gate fixture');
      Object.assign(currentGate, structuredClone(priorGate), {
        at: 'validators',
        outcome: 'open',
      });
      expect(currentGate).toMatchObject({
        cycle: 2,
        reviewRounds: priorGate.reviewRounds,
        checkFailures: priorGate.checkFailures,
        roundAllowance: priorGate.roundAllowance,
        checkAllowance: priorGate.checkAllowance,
        lastDecisions: priorGate.lastDecisions,
      });
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    // merge-conflict-with-main 0.1: a final-review validator the merge check refused parks the
    // gate on a no-verdict — no `cr.gate.max_cycles`, and no record id on the gate.
    it('the final review parked on a merge conflict with the target branch', async () => {
      const id = await crAt(h, 'final_review');
      record(h, id, 'rec-cr', 'cr_reviewer', {
        stepKey: 'default-cr-10--cr_reviewer/cycle-1',
        cycle: 1,
        status: 'failed',
        errorMessage: CONFLICT_REASON,
      });
      await openMergeConflict(id, 'cr_reviewer', 'rec-cr');
      park(h, id, {
        stepIndex: 10,
        activityType: null,
        reason: `cr_reviewer produced no verdict: ${CONFLICT_REASON}`,
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });
      live(h, id, { stepIndex: 10, phaseId: null, producer: 'cr_reviewer', activityRecordIds: [] });
      const snapshot = await getCrSnapshotService().getSnapshot(id, null);
      expect(snapshot?.problem).toMatchObject({
        overridable: false,
        conflict: { id: expect.any(String) },
      });

      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    // snapshot-problem.int.spec.ts's merge-conflict row: even with an exhaustion right before the
    // park, the open merge conflict the park's record raised keeps it closed.
    it('a merge-conflict park with an exhaustion right before it', async () => {
      const id = await crAt(h, 'final_review');
      record(h, id, 'rec-cr', 'cr_reviewer', {
        stepKey: 'default-cr-10--cr_reviewer/cycle-1',
        cycle: 1,
        status: 'failed',
        errorMessage: CONFLICT_REASON,
      });
      await openMergeConflict(id, 'cr_reviewer', 'rec-cr');
      exhausted(h, id, { producer: 'cr_reviewer', validators: ['cr_reviewer'] });
      park(h, id, {
        stepIndex: 10,
        activityType: null,
        reason: `cr_reviewer produced no verdict: ${CONFLICT_REASON}; gate cycle: 1 cycles exhausted`,
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });
      live(h, id, {
        stepIndex: 10,
        phaseId: null,
        producer: 'cr_reviewer',
        activityRecordIds: ['rec-cr'],
      });
      // The gate did run out (`ranOutOfCycles`); the merge conflict is what closes it.
      const snapshot = await getCrSnapshotService().getSnapshot(id, null);
      expect(snapshot?.problem).toMatchObject({
        overridable: false,
        conflict: { activityType: 'cr_reviewer' },
      });
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });

    // `park` sets the live gate and writes `blocked` before `cr.blocked` is stored.
    it('the live gate is parked but its `cr.blocked` is not stored yet', async () => {
      const id = await crAt(h, 'design_review');
      exhausted(h, id, {
        producer: 'solution_architect',
        validators: ['design_review_l2', 'design_review_security'],
      });
      transition(h, id, 'blocked', `step 3 blocked: ${DESIGN_EXHAUSTED}`);
      live(h, id, {
        stepIndex: 3,
        phaseId: null,
        producer: 'solution_architect',
        activityRecordIds: [],
      });
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_EXHAUSTED));
      nothingDone(h, id, called);
    });
  });

  // ── refused: the running workflow is not parked on a review gate ──────────

  describe('refused — 409 not-parked-on-a-review', () => {
    const NOT_PARKED = 'not-parked-on-a-review';

    it('a non-gate error park (an activity that failed)', async () => {
      const id = await crAt(h, 'planning');
      record(h, id, 'rec-pt', 'planning_triage', {
        stepKey: 'default-cr-7--planning_triage/cycle-1',
        status: 'failed',
        errorMessage: 'Error: model returned no submit',
      });
      park(h, id, {
        stepIndex: 4,
        activityType: 'planning_triage',
        reason: 'Error: model returned no submit',
      });
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    // The merge check before the close (`cr_closer`, an activity step, no gate).
    it('a merge-conflict park at the close', async () => {
      const id = await crAt(h, 'final_review');
      record(h, id, 'rec-close', 'cr_closer', {
        stepKey: 'default-cr-13--cr_closer/cycle-1',
        status: 'failed',
        errorMessage: CONFLICT_REASON,
      });
      await openMergeConflict(id, 'cr_closer', 'rec-close');
      park(h, id, { stepIndex: 13, activityType: 'cr_closer', reason: CONFLICT_REASON });
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    // A person's wait enters `blocked` with no `cr.blocked` and no parked gate.
    it('a person’s wait', async () => {
      const id = await crAt(h, 'design_review');
      transition(h, id, 'blocked', 'awaiting human verdict');
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    it('a person’s wait after an exhausted park was resumed', async () => {
      const id = await crAt(h, 'design_review');
      parkDesignExhausted(h, id);
      transition(h, id, 'design_review', 'resume from block');
      transition(h, id, 'blocked', 'awaiting human verdict');
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    it('a paused CR', async () => {
      const id = await crAt(h, 'paused');
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    it('a CR in progress', async () => {
      const id = await crAt(h, 'design');
      live(h, id, null);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });

    // A worker that predates `parkedGate` answers without it: read as not parked on a gate.
    it('a worker whose status carries no parkedGate at all', async () => {
      const id = await crAt(h, 'design_review');
      const gate = parkDesignExhausted(h, id);
      expect(gate.stepIndex).toBe(3);
      h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
        status: 'blocked',
        definitionHash: h.store.crDefinitions.get(id)?.hash ?? null,
      });
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, NOT_PARKED));
      nothingDone(h, id, called);
    });
  });

  // ── refused before the workflow is asked ──────────────────────────────────

  describe('refused — before the workflow is asked', () => {
    it('a draft: 409 not-started', async () => {
      const id = await crAt(h, 'draft');
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(refusedBody(id, 'not-started'));
      nothingDone(h, id, called);
    });

    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      it(`a ${status} CR: 409 ${status}`, async () => {
        const id = await crAt(h, status);
        // Even with an exhausted gate's rows on record.
        exhausted(h, id, { producer: 'solution_architect', validators: ['design_review_l1'] });
        event(h, id, 'cr.blocked', tick(), {
          stepIndex: 3,
          activityType: null,
          blockKind: 'error',
          reason: DESIGN_EXHAUSTED,
          gate: { phaseId: null, producer: 'solution_architect' },
        });
        live(h, id, {
          stepIndex: 3,
          phaseId: null,
          producer: 'solution_architect',
          activityRecordIds: [],
        });
        const called = await override(h, id);
        expect(called.res.status).toBe(409);
        expect(called.res.body).toEqual(refusedBody(id, status));
        nothingDone(h, id, called);
      });
    }

    it('an exhausted gate whose workflow cannot replay: 409 workflow-stuck', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      h.store.stuckWorkflows = new Map([
        [`cr-${id}`, { attempt: 7, reason: 'Nondeterminism error' }],
      ]);
      const called = await override(h, id);
      expect(called.res.status).toBe(409);
      expect(called.res.body).toEqual(
        refusedBody(
          id,
          'workflow-stuck: it cannot replay its own history (failed workflow task, attempt 7) — Nondeterminism error. ' +
            'This happens when the workflow code changed while this change request was mid-run. ' +
            'Signals are accepted and never executed, so nothing sent here would run.',
        ),
      );
      nothingDone(h, id, called);
    });

    it('an unknown change request: 404', async () => {
      const called = await override(h, UNKNOWN_CR);
      expect(called.res.status).toBe(404);
      expect(called.res.body).toEqual(
        errorBody('NOT_FOUND', `ChangeRequest ${UNKNOWN_CR} not found`),
      );
      expect(h.store.sentSignals).toEqual([]);
      expect(h.audit.events).toEqual([]);
    });

    for (const [what, body] of [
      ['no reason', {}],
      ['a blank reason', { reason: '   ' }],
      ['a reason over 2000 characters', { reason: 'x'.repeat(2001) }],
    ] as const) {
      it(`${what}: 400 VALIDATION_FAILED`, async () => {
        const id = await crAt(h, 'design_review');
        live(h, id, parkDesignExhausted(h, id));
        const called = await override(h, id, body);
        expect(called.res.status).toBe(400);
        expect(called.res.body).toEqual({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            correlationId: expect.any(String),
            details: expect.any(Array),
          },
        });
        nothingDone(h, id, called);
      });
    }
  });

  // ── who may call ──────────────────────────────────────────────────────────

  describe('a System — the route does not declare allowsSystems()', () => {
    it('a registered System on an exhausted gate: 403 SYSTEM_NOT_ALLOWED', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      const called = await override(h, id, { reason: REASON }, SYSTEM);
      expect(called.res.status).toBe(403);
      expect(called.res.body).toEqual(
        errorBody('SYSTEM_NOT_ALLOWED', `${SYSTEM_NAME} may not call this route`),
      );
      nothingDone(h, id, called);
    });

    it('a machine token no System is registered for: 403 UNKNOWN_SYSTEM', async () => {
      const id = await crAt(h, 'design_review');
      live(h, id, parkDesignExhausted(h, id));
      const called = await override(h, id, { reason: REASON }, UNREGISTERED);
      expect(called.res.status).toBe(403);
      expect(called.res.body).toEqual(
        errorBody('UNKNOWN_SYSTEM', 'No system is registered for client nobody-client'),
      );
      nothingDone(h, id, called);
    });
  });
});
