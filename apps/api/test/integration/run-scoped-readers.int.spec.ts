// The readers of _plans/activity-data-model.md 5.1 (readers.md §6, §8, §11, §13) over the fakes:
// each change request has run 1 (ended) and run 2 (current), with records of both kept (as Phase 6
// will keep them). The old run never answers a current-run question — the attempt `cr_transcript`
// reads by default, the running step `cr_events` names, park triage's records, the record
// `retry_step` would redo, the live phases, a slot's pending ticket — while a record asked for by
// id answers in any run, and a record with no run (the intake, a legacy record) still answers.
// `cr_documents` (every run) lists both runs' documents, grouped and labelled by run.

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import { readParkFacts } from '../../src/change-requests/core/decide/park-triage/facts.js';
import { stepFileRel } from '../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { runScopeOf } from '../../src/change-requests/core/domain/run-history-scope.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  crDocuments,
  crEvents,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { attemptOf } from '../../src/change-requests/features/agent-interface/transcript-tool.js';
import { seedFakeRun } from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const OPS = { kind: 'system', id: 'ops-system', customerId: null } as unknown as OperationsSystem;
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
  seedFakeRun(h.store, {
    id: old,
    changeRequestId,
    number: 1,
    reason: 'start',
    redoRequestId: null,
    startedAt: at,
    startedBy: null,
    endedAt: at,
    endReason: 'restarted',
    source: 'workflow',
  });
  seedFakeRun(
    h.store,
    {
      id: current,
      changeRequestId,
      number: 2,
      reason: 'restart',
      redoRequestId: null,
      startedAt: at,
      startedBy: null,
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

describe('§8 transcript, running step, park triage — the current run', () => {
  it('cr_transcript reads the current run’s latest attempt by default, and an old one by id', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const now = record(cr.id, current);
    // Run 1's attempt started after run 2's in this fixture: the default still never takes it.
    const earlier = record(cr.id, old);
    const records = [...h.store.activityRecords.values()];
    const scope = runScopeOf(current, true);

    expect(attemptOf(records, null, scope)?.id).toBe(now.id);
    expect(attemptOf(records, earlier.id, scope)?.id).toBe(earlier.id);
    // Never a run: the latest of any, as before run history.
    expect(attemptOf(records)?.id).toBe(earlier.id);
    // Runs, none current (a stranded reset's draft): no run's attempt is the default.
    expect(attemptOf(records, null, runScopeOf(null, true))).toBeNull();
  });

  it('cr_events names the current run’s running step, never an earlier run’s left in_progress', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    record(cr.id, old, { activityType: 'solution_architect', status: 'in_progress' });
    record(cr.id, current, { activityType: 'developer', status: 'in_progress' });

    const result = await crEvents(OPS, { changeRequestId: cr.id, limit: 100, turns: true });

    expect(result.says).toContain('The running developer has no turns here');
    expect(result.says).not.toContain('solution_architect');
  });

  it('park triage reads the current run’s records and the intake, never an earlier run’s', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const intake = record(cr.id, null, { activityType: 'request_intake' });
    const earlier = record(cr.id, old);
    const now = record(cr.id, current);

    const facts = await readParkFacts(cr.id);
    if (facts === null) throw new Error('no park facts');
    const ids = facts.records.map((r) => r.id);
    expect(ids).toContain(intake.id);
    expect(ids).toContain(now.id);
    expect(ids).not.toContain(earlier.id);
  });
});

describe('§12 cr_documents — every run, grouped by run', () => {
  it('lists each run’s documents under its run, run 1 first, the same step key in both', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const stepKey = 'default-cr-2/cycle-1';
    const row = await getChangeRequestService().findById(cr.id);
    if (row === null) throw new Error('no change request');
    const path = stepFileRel(row.crNumber, row.slug, stepKey, 'design.md');
    // Run 2's record is written first: the list is grouped by run, not by insertion alone.
    const now = record(cr.id, current, {
      activityType: 'solution_architect',
      inputData: { stepKey },
    });
    const earlier = record(cr.id, old, {
      activityType: 'solution_architect',
      inputData: { stepKey },
    });
    const documents = getProducedDocumentRepository();
    await documents.save(cr.id, earlier.id, path, '# run 1');
    await documents.save(cr.id, now.id, path, '# run 2');

    const result = await crDocuments(OPS, { changeRequestId: cr.id });

    expect(
      result.documents.map((d) => [d.activityRecordId, d.run]).filter(([, run]) => run != null),
    ).toEqual([
      [earlier.id, 1],
      [now.id, 2],
    ]);
  });
});

describe('§11 phases — the current run’s live phases', () => {
  it('findByCrId leaves out an earlier run’s live phase and keeps one with no run', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const phases = getPhaseService();
    const inOld = await phases.create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'a',
      runId: old,
    });
    const inCurrent = await phases.create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'b',
      runId: current,
    });
    const legacy = await phases.create({ changeRequestId: cr.id, phaseNumber: 2, phaseName: 'c' });

    const found = (await phases.findByCrId(cr.id)).map((p) => p.id);

    expect(found).toEqual([inCurrent.id, legacy.id]);
    expect(found).not.toContain(inOld.id);
  });
});

describe('§13 tickets — the current run’s pending tickets', () => {
  it('a slot’s pending ticket whose record ran in an earlier run never answers', async () => {
    const cr = await seedChangeRequest(h, { title: 'Two runs', status: 'implementation' });
    const { old, current } = twoRuns(cr.id);
    const tickets = getInteractiveTicketService();
    const ticket = async (activityRecordId: string, stepKey: string) =>
      tickets.create({
        slot: { changeRequestId: cr.id, phaseId: null, activityType: 'developer', stepKey },
        activityRecordId,
        kind: 'human',
        context: {
          changeRequestId: cr.id,
          changeRequestNumber: 1,
          changeRequestSlug: 'two-runs',
          repositoryId: 'repo-1',
          worktreePath: '/worktrees/none',
          changeRequestBranch: 'rogo/none',
          correlationId: 'corr',
        },
      } as never);
    const slot = (stepKey: string) => ({
      changeRequestId: cr.id,
      phaseId: null,
      activityType: 'developer',
      stepKey,
    });
    const earlier = await ticket(record(cr.id, old).id, 'default-cr-6/cycle-1');
    const now = await ticket(record(cr.id, current).id, 'default-cr-6/cycle-2');

    expect(await tickets.findPendingForSlot(slot('default-cr-6/cycle-1'))).toBeNull();
    expect((await tickets.findPendingForSlot(slot('default-cr-6/cycle-2')))?.id).toBe(now.id);
    expect((await tickets.listPendingForCr(cr.id)).map((t) => t.id)).toEqual([now.id]);
    expect((await tickets.listPending()).map((t) => t.id)).not.toContain(earlier.id);
  });
});
