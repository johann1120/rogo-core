// `StepInService.noteToRun` (_plans/agent-cr-wait-note-and-step-handoff.md 2.2, 2.4, 2.6): a note
// from whoever manages the change request reaches the running step at its next boundary through
// the slot's watch, worded as a manager's; each refusal in order; audited `note_sent` with the
// caller and no step-in. The copy's note keeps its own checks and the same push.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { IStepIns, StepInRow } from '../../../src/change-requests/core/ports/StepIns.port.js';
import { CrStoreRunInterventions } from '../../../src/change-requests/core/step-in/cr-store-run-interventions.js';
import { StepInService } from '../../../src/change-requests/core/step-in/StepInService.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CR = 'cr-1';
const SLOT = 'p1--developer/cycle-1';
const SYSTEM = 'system:ops-1';

function record(id: string, over: Partial<ActivityRecordRow> & { input?: object } = {}) {
  const now = new Date('2026-11-17T10:00:00.000Z');
  const { input, ...rest } = over;
  return {
    id,
    changeRequestId: CR,
    phaseId: 'phase-row-1',
    activityType: 'developer',
    agentId: null,
    status: 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      stepKey: SLOT,
      execution: { mode: 'headless', harness: 'claude_code' },
      ...input,
    },
    outputData: null,
    errorMessage: null,
    correlationId: 'c',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...rest,
  } as ActivityRecordRow;
}

function world() {
  const memory = createInMemoryStore();
  memory.changeRequests.set(CR, { id: CR, repositoryId: 'repo' } as ChangeRequest);
  createFakeCrDocument(memory, CR, { generation: 0, status: 'implementing' });
  const interventions = new CrStoreRunInterventions({
    store: () => new FakeCrStore(memory),
    logger: { warn: vi.fn() },
    pollMs: 10,
    now: () => new Date('2026-11-17T10:00:30.000Z'),
    wake: () => Promise.resolve(),
  });
  const records: ActivityRecordRow[] = [];
  let openSteer: StepInRow | null = null;
  const stepIns = {
    openSteerOf: () => Promise.resolve(openSteer),
  } as unknown as IStepIns;
  const service = new StepInService({
    stepIns: () => stepIns,
    interventions: () => interventions,
    records: () => ({ listForChangeRequest: () => Promise.resolve(records) }),
    logger: { info: vi.fn(), warn: vi.fn() },
    now: () => new Date('2026-11-17T10:00:30.000Z'),
  });
  return {
    service,
    interventions,
    records,
    steeredBy: (row: Partial<StepInRow>) => {
      openSteer = row as StepInRow;
    },
  };
}

describe('noteToRun', () => {
  let audit: FakeAuditEmitter;
  beforeEach(() => {
    audit = new FakeAuditEmitter();
    registerAuditEmitter(audit);
  });
  afterEach(() => {
    resetAuditEmitter();
  });

  it('reaches the running step at its next boundary, worded as a manager’s, audited with the caller', async () => {
    const w = world();
    w.records.push(record('rec-1'));
    const watch = w.interventions.watch(CR, SLOT);

    const target = await w.service.noteToRun(CR, {
      activityRecordId: 'rec-1',
      text: 'S5 is skipped: do not do it.',
      by: SYSTEM,
      byName: 'Rogo ops bots',
    });

    expect(target).toMatchObject({ activityRecordId: 'rec-1', activityType: 'developer' });
    await vi.waitFor(() => {
      expect(watch.takeNote()).toBe(
        'A note from Rogo ops bots, managing this change request: S5 is skipped: do not do it.',
      );
    });
    watch.stop();
    expect(audit.ofType('cr.stepped_in').map((e) => e.payload)).toEqual([
      { event: 'note_sent', by: SYSTEM, activityRecordId: 'rec-1' },
    ]);
  });

  it('refuses each case with its code, in order, and sends nothing', async () => {
    const w = world();
    const cases: [ActivityRecordRow, string][] = [
      [record('ended', { status: 'success' }), 'NOT_RUNNING'],
      [record('member', { input: { panel: { role: 'member' } } }), 'PANEL_MEMBER'],
      [
        record('hosted', {
          input: { execution: { mode: 'auto_session', harness: 'claude_code' } },
        }),
        'NOT_HEADLESS',
      ],
      [
        record('none', { input: { execution: { mode: 'headless', harness: 'none' } } }),
        'NOTES_UNSUPPORTED',
      ],
    ];
    for (const [row] of cases) w.records.push(row);
    for (const [row, code] of cases) {
      await expect(
        w.service.noteToRun(CR, { activityRecordId: row.id, text: 'x', by: SYSTEM }),
      ).rejects.toMatchObject({ code });
    }
    await expect(
      w.service.noteToRun(CR, { activityRecordId: 'missing', text: 'x', by: SYSTEM }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(audit.ofType('cr.stepped_in')).toEqual([]);
  });

  it('refuses STEPPED_IN while a person has stepped into that run', async () => {
    const w = world();
    w.records.push(record('rec-1'));
    w.steeredBy({ activityRecordId: 'rec-1' });
    await expect(
      w.service.noteToRun(CR, { activityRecordId: 'rec-1', text: 'x', by: SYSTEM }),
    ).rejects.toMatchObject({ code: 'STEPPED_IN' });
  });

  it('refuses STALE, not NOT_RUNNING, when the bound attempt has moved on', async () => {
    const w = world();
    w.records.push(record('rec-1', { status: 'success' }));
    await expect(
      w.service.noteToRun(CR, { activityRecordId: 'rec-1', text: 'x', by: SYSTEM, bound: true }),
    ).rejects.toMatchObject({ code: 'STALE' });
  });

  it('names the running attempt a note would reach: the newest, never a panel member', async () => {
    const w = world();
    expect(await w.service.runningAttempt(CR)).toBeNull();
    w.records.push(
      record('older', { createdAt: new Date('2026-11-17T09:00:00.000Z') }),
      record('member', {
        createdAt: new Date('2026-11-17T11:00:00.000Z'),
        input: { panel: { role: 'member' } },
      }),
      record('consolidator', {
        createdAt: new Date('2026-11-17T10:30:00.000Z'),
        input: { panel: { role: 'consolidator' } },
      }),
    );
    expect(await w.service.runningAttempt(CR)).toMatchObject({ activityRecordId: 'consolidator' });
  });
});
