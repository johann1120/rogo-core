// The intake store behind the Dashboard's signal
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): each of the
// writes that move an intake or what its review shows signals once, with the intake's customer; a
// write that moved nothing and every read signal nothing; a failed signal is
// logged and leaves the write done.

import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import type {
  NewIntake,
  NewQuestion,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { SignallingIntakeStore } from '../../../src/change-requests/core/cr-intake/SignallingIntakeStore.js';
import { currentRunIds } from '../../../src/run-context.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';

const CUSTOMER = randomUUID();

function newIntake(): NewIntake {
  return {
    customerId: CUSTOMER,
    workItemId: randomUUID(),
    workItemRef: 'RQ-22',
    kind: 'request',
    mode: 'auto_session',
    pinned: {},
    doneWhen: [{ id: 'DW1', text: 'It logs in' }],
    workItemVersion: new Date('2026-09-27T10:00:00.000Z'),
    workItemDigest: 'd'.repeat(64),
    createdBy: 'ops@example.com',
  };
}

const question: NewQuestion = {
  id: 'Q1',
  batch: 1,
  question: 'Which screen?',
  why: 'It decides the scope.',
  affects: ['C1.scope'],
  options: [{ id: 'a', label: 'The list', detail: 'Only the list' }],
};

describe('SignallingIntakeStore', () => {
  let inner: FakeIntakeStore;
  let signal: FakeWorkSignal;
  let warned: { message: string; fields: Record<string, unknown>; intakeId?: string }[];
  let store: SignallingIntakeStore;

  beforeEach(() => {
    inner = new FakeIntakeStore();
    signal = new FakeWorkSignal();
    warned = [];
    // The frame's intake id as the logger's mixin would write it (run-logging 9.1).
    store = new SignallingIntakeStore(inner, signal, (message, fields) => {
      const { intakeId } = currentRunIds();
      warned.push({ message, fields, ...(intakeId !== undefined && { intakeId }) });
    });
  });

  // The signals so far, for the one intake a case made.
  const told = (id: string) => signal.of('intake', id).map((s) => s.customerId);

  it('signals a new intake once, with its customer', async () => {
    const intake = await store.create(newIntake());
    expect(signal.signals).toEqual([
      { customerId: CUSTOMER, subject: { type: 'intake', id: intake.id } },
    ]);
  });

  it('signals a status moved, and nothing for a guarded move that matched nothing', async () => {
    const intake = await store.create(newIntake());
    await store.setStatus(intake.id, 'drafting');
    expect(told(intake.id)).toEqual([CUSTOMER, CUSTOMER]);
    expect(await store.setStatus(intake.id, 'asking', { from: ['approving'] })).toBeNull();
    expect(told(intake.id)).toHaveLength(2);
  });

  it('signals a claimed approval, and nothing for a lost claim', async () => {
    const intake = await store.create(newIntake());
    await inner.addProposal(intake.id, {
      proposal: { changeRequests: [] },
      changed: [],
      submitted: true,
      verdict: 'proceed',
    });
    expect((await store.claimApproval(intake.id, 9)).outcome).toBe('stale');
    expect(told(intake.id)).toHaveLength(1);
    expect((await store.claimApproval(intake.id, 1)).outcome).toBe('claimed');
    expect(told(intake.id)).toEqual([CUSTOMER, CUSTOMER]);
  });

  it('signals every proposal version, a draft and a submission, once each', async () => {
    const intake = await store.create(newIntake());
    await store.addProposal(intake.id, { proposal: {}, changed: [] });
    expect(told(intake.id)).toEqual([CUSTOMER, CUSTOMER]);
    await store.addProposal(intake.id, {
      proposal: { understood: ['u'] },
      changed: ['understood'],
    });
    expect(told(intake.id)).toHaveLength(3);
    expect((await inner.get(intake.id))?.status).toBe('reading');
    await store.addProposal(intake.id, {
      proposal: { changeRequests: [{ key: 'C1' }] },
      changed: [],
      submitted: true,
      verdict: 'proceed',
    });
    expect(told(intake.id)).toHaveLength(4);
  });

  it('signals decisions recorded', async () => {
    const intake = await store.create(newIntake());
    await store.upsertDecisions(intake.id, [
      { id: 'D1', decision: 'Which export', chosen: 'CSV', reason: 'Asked for', source: 'owner' },
    ]);
    expect(told(intake.id)).toEqual([CUSTOMER, CUSTOMER]);
    expect(await inner.decisions(intake.id)).toHaveLength(1);
  });

  it('signals a batch of questions asked, with the intake’s customer', async () => {
    const intake = await store.create(newIntake());
    await store.upsertQuestions(intake.id, [question]);
    expect(told(intake.id)).toEqual([CUSTOMER, CUSTOMER]);
  });

  it('signals nothing for a read, or a write the Dashboard does not show', async () => {
    const intake = await store.create(newIntake());
    await store.upsertQuestions(intake.id, [question]);
    const before = signal.signals.length;
    await store.get(intake.id);
    await store.openFor(intake.workItemId);
    await store.forWorkItem(intake.workItemId);
    await store.openForCustomer(CUSTOMER);
    await store.openIds();
    await store.questions(intake.id);
    await store.waitingBatch(intake.id);
    await store.latestProposal(intake.id);
    await store.decisions(intake.id);
    await store.comments(intake.id);
    await store.addComment(intake.id, { anchor: 'message', text: 'Hi', by: null });
    await store.mergeEngineDraft(intake.id, { calls: 1 });
    await store.readEngineDraft(intake.id);
    expect(signal.signals).toHaveLength(before);
  });

  it('logs a failed signal and leaves the write done', async () => {
    signal.failWith(new Error('redis is down'));
    const intake = await store.create(newIntake());
    expect(await inner.get(intake.id)).toEqual(intake);
    const moved = await store.setStatus(intake.id, 'drafting');
    expect(moved?.status).toBe('drafting');
    await store.upsertQuestions(intake.id, [question]);
    expect(await inner.questions(intake.id)).toHaveLength(1);
    expect(warned).toHaveLength(3);
    expect(warned[0]).toEqual({
      message: 'cr_intake.signal_failed',
      fields: { err: expect.objectContaining({ message: 'redis is down' }) },
      intakeId: intake.id,
    });
    expect(signal.signals).toEqual([]);
  });
});
