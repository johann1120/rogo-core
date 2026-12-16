// The snapshot's readers of _plans/activity-data-model.md 5.1 (readers.md §14) over the fakes:
// each change request has run 1 (ended) and run 2 (current), with records of both kept (as Phase 6
// will keep them). The old run never answers a current-run question — the snapshot's open
// tickets, the design revisions a design review reads, the cost a redo preview counts — and each
// reader's own acceptance rule still picks among the current run's records (the tickets the state
// names, the producer's own deliveries, the finished records).

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { loadDesignRevisions } from '../../src/change-requests/core/human-loop/ticket-decision.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { currentStepKey } from '../../src/change-requests/core/state/status.js';
import { seedFakeRun } from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
} from '../_helpers/cr-state-controls.js';
import { finishStepsBefore, KEYS } from '../_helpers/redo.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const AGENT = '00000000-0000-4000-8000-000000000048';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

// Run 1 (ended by a restart) and run 2 (current) in the fake run history.
function twoRuns(changeRequestId: string): { old: string; current: string } {
  const old = randomUUID();
  const current = randomUUID();
  const at = new Date('2026-11-01T09:00:00.000Z');
  const run = { changeRequestId, redoRequestId: null, startedAt: at, startedBy: null } as const;
  seedFakeRun(h.store, {
    ...run,
    id: old,
    number: 1,
    reason: 'start',
    endedAt: at,
    endReason: 'restarted',
    source: 'workflow',
  });
  seedFakeRun(
    h.store,
    {
      ...run,
      id: current,
      number: 2,
      reason: 'restart',
      endedAt: null,
      endReason: null,
      source: 'workflow',
    },
    { current: true },
  );
  return { old, current };
}

let clock = Date.parse('2026-11-01T10:00:00.000Z');
function record(
  changeRequestId: string,
  runId: string | null,
  over: Partial<ActivityRecordRow> = {},
): ActivityRecordRow {
  clock += 60_000;
  const at = new Date(clock);
  const row: ActivityRecordRow = {
    id: randomUUID(),
    changeRequestId,
    phaseId: null,
    activityType: 'developer',
    agentId: AGENT,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: 'default-cr-6/cycle-1' },
    outputData: null,
    errorMessage: null,
    correlationId: `corr-${String(clock)}`,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    runId,
    ...over,
  };
  h.store.activityRecords.set(row.id, row);
  return row;
}

function session(activityRecordId: string, apiCostUsd: number): void {
  const id = randomUUID();
  h.store.agentSessions.set(id, {
    id,
    activityRecordId,
    agentId: AGENT,
    status: 'completed',
    tokensInput: 1,
    tokensOutput: 1,
    apiCostUsd,
    model: 'qwen',
    errorMessage: null,
    startedAt: new Date(clock),
    completedAt: new Date(clock),
    metadata: null,
  } as never);
}

// A design the architect delivered, with its rendered documents.
function design(crId: string, runId: string, title: string, over: Partial<ActivityRecordRow> = {}) {
  return record(crId, runId, {
    activityType: 'solution_architect',
    inputData: { stepKey: 'default-cr-2--solution_architect/cycle-1' },
    outputData: { renderedDocuments: { 'design.md': `# ${title}` }, payload: { title } },
    ...over,
  });
}

// A started change request at plan review, redoable from its design.
async function startedCr(): Promise<string> {
  installProjectedInputUpdates(h.store);
  const created = await request(h.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'redo me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(h.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  const cr = h.store.changeRequests.get(id);
  if (cr) h.store.changeRequests.set(id, { ...cr, status: 'plan_review' });
  installStoredCrFixture(h.store, id);
  finishStepsBefore(h.store, id);
  h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status: 'plan_review',
    definitionHash: h.store.crDefinitions.get(id)?.hash,
  });
  return id;
}

describe('§14 the snapshot’s open tickets — the state’s, of the current run', () => {
  it('a stale ref to an earlier run’s pending ticket never shows; an unnamed current one neither', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const tickets = getInteractiveTicketService();
    const ticket = (activityRecordId: string, stepKey: string) =>
      tickets.create({
        slot: { changeRequestId: cr.id, phaseId: null, activityType: 'developer', stepKey },
        activityRecordId,
        kind: 'human',
        context: {
          changeRequestId: cr.id,
          changeRequestNumber: cr.number,
          changeRequestSlug: 'two-runs',
          repositoryId: cr.repositoryId,
          worktreePath: '/worktrees/none',
          changeRequestBranch: 'rogo/none',
          correlationId: 'corr',
        },
      } as never);
    const earlier = await ticket(record(cr.id, old).id, 'default-cr-6/cycle-1');
    const named = await ticket(record(cr.id, current).id, 'default-cr-6/cycle-2');
    // Same run, pending, but not the one the state waits on: the acceptance rule leaves it out.
    const unnamed = await ticket(record(cr.id, current).id, 'default-cr-6/cycle-3');

    const projection = h.store.crProjections.get(cr.id);
    if (projection === undefined) throw new Error('no state');
    const key = currentStepKey(projection.state);
    const step =
      key === null ? undefined : new Map(Object.entries(projection.state.steps)).get(key);
    if (step === undefined) throw new Error('no current step');
    step.waitingRefs = {
      a: { kind: 'ticket', id: earlier.id },
      b: { kind: 'ticket', id: named.id },
    } as never;

    const snapshot = await getCrSnapshotService().getSnapshot(cr.id, null);

    expect(snapshot?.openTickets.map((t) => t.id)).toEqual([named.id]);
    expect(snapshot?.openTickets.map((t) => t.id)).not.toContain(unnamed.id);
    // The flat lists carry every run's records, each with its run; `currentRunId` scopes them.
    expect(snapshot?.currentRunId).toBe(current);
    expect(new Set(snapshot?.crActivityRecords.map((r) => r.runId ?? null))).toEqual(
      new Set([old, current, null]),
    );
  });
});

describe('§14 loadDesignRevisions — the current run’s design revisions', () => {
  it('an earlier run’s design is neither the one under review nor the one before it', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'design_review' });
    const { old, current } = twoRuns(cr.id);
    const now = design(cr.id, current, 'run 2');
    // Run 1's design written after run 2's in this fixture: it still never answers.
    design(cr.id, old, 'run 1');

    const revisions = await loadDesignRevisions(cr.id);

    expect(revisions.current.activityRecordId).toBe(now.id);
    expect(revisions.current.revisionId).toBe(1);
    expect(revisions.previous).toBeNull();
  });

  it('in the current run, a newer panel member’s design is not a revision; the producer’s own are', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'design_review' });
    const { old, current } = twoRuns(cr.id);
    design(cr.id, old, 'run 1');
    const first = design(cr.id, current, 'first');
    const revised = design(cr.id, current, 'revised');
    design(cr.id, current, 'member', {
      inputData: { stepKey: 'default-cr-2--solution_architect/cycle-2', panel: { role: 'member' } },
    });

    const revisions = await loadDesignRevisions(cr.id);

    expect(revisions.current.activityRecordId).toBe(revised.id);
    expect(revisions.previous?.activityRecordId).toBe(first.id);
    expect([revisions.previous?.revisionId, revisions.current.revisionId]).toEqual([1, 2]);
  });

  it('no current run: every run’s designs count, as before run history', async () => {
    const cr = await seedChangeRequest(h, { title: 'Legacy', status: 'design_review' });
    const first = design(cr.id, randomUUID(), 'one');
    const second = design(cr.id, randomUUID(), 'two');

    const revisions = await loadDesignRevisions(cr.id);

    expect(revisions.current.activityRecordId).toBe(second.id);
    expect(revisions.previous?.activityRecordId).toBe(first.id);
  });
});

describe('§14 the redo preview’s cost — the current run’s finished records', () => {
  it('counts the current run’s finished design, never an earlier run’s nor a running one', async () => {
    const id = await startedCr();
    const { old, current } = twoRuns(id);
    const designOf = (runId: string, status = 'success') =>
      record(id, runId, {
        activityType: 'solution_architect',
        status,
        inputData: { activityType: 'solution_architect', stepKey: KEYS.design },
      });
    session(designOf(old).id, 5);
    session(designOf(current).id, 1.25);
    // The same run's newer attempt, still running: its cost so far is not spent yet.
    session(designOf(current, 'in_progress').id, 9);

    const res = await request(h.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.spentUsd).toBe(1.25);
  });
});
