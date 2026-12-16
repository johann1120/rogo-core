// The IntakesInFlight port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6b): change request intake's published read, over the intake store under
// test — the fake in `pnpm check` (IntakesInFlight.fake.spec.ts), Prisma on the
// e2e database (test/e2e/change-requests/intakes-in-flight.contract.e2e.spec.ts).
//
// Each open status is yours or moving; a closed intake is left out; another
// customer's is never seen. Customer and work item ids are fresh per case.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { IntakesInFlightService } from '../../src/change-requests/core/cr-intake/intakes-in-flight.js';
import {
  type IIntakeStore,
  type NewQuestion,
  registerIntakeStore,
} from '../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import type { Intake, IntakeStatus } from '../../src/change-requests/core/cr-intake/types.js';

export interface IntakesInFlightContractHarness {
  store: IIntakeStore;
  // Removes every intake of these work items, and everything kept with them.
  reset(workItemIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

// Past the millisecond the last write was made in, so an order by time is
// not a tie.
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function question(id: string, batch: number): NewQuestion {
  return {
    id,
    batch,
    question: `What about ${id}?`,
    why: 'It decides the scope.',
    affects: ['C1.scope'],
    options: [{ id: 'a', label: 'Keep it', detail: 'Nothing changes' }],
    callId: `call-${String(batch)}`,
  };
}

export function describeIntakesInFlightContract(
  name: string,
  factory: () => Promise<IntakesInFlightContractHarness>,
): void {
  describe(`IntakesInFlight contract — ${name}`, () => {
    let h: IntakesInFlightContractHarness;
    let used: string[] = [];
    const port = new IntakesInFlightService();

    async function intake(
      customerId: string,
      status: IntakeStatus = 'reading',
      workItemRef = 'RQ-22',
    ): Promise<Intake> {
      const workItemId = randomUUID();
      used.push(workItemId);
      const created = await h.store.create({
        customerId,
        workItemId,
        workItemRef,
        kind: 'request',
        mode: 'auto_session',
        pinned: {},
        doneWhen: [{ id: 'DW1', text: 'It logs in' }],
        workItemVersion: new Date('2026-09-27T10:00:00.000Z'),
        workItemDigest: 'd'.repeat(64),
        createdBy: 'ops@example.com',
      });
      if (status === 'reading') return created;
      const moved = await h.store.setStatus(created.id, status);
      if (moved === null) throw new Error('the status moved');
      return moved;
    }

    beforeAll(async () => {
      h = await factory();
      registerIntakeStore(h.store);
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('shows an intake at work as moving, with its page and when it started', async () => {
      const customerId = randomUUID();
      const reading = await intake(customerId, 'reading', 'B-7');
      const [row] = await port.open(customerId);
      expect(row).toEqual({
        intakeId: reading.id,
        workItemId: reading.workItemId,
        number: 1,
        status: 'reading',
        state: 'moving',
        since: reading.updatedAt.toISOString(),
        createdAt: reading.createdAt.toISOString(),
        questionsWaiting: 0,
        proposes: null,
        href: '/work-items/B-7/intake/1',
      });
    });

    it.each([
      'drafting',
      'approving',
    ] as const)('shows an intake %s as moving, since its row last changed', async (status) => {
      const customerId = randomUUID();
      const moved = await intake(customerId, status);
      const [row] = await port.open(customerId);
      expect(row).toMatchObject({
        status,
        state: 'moving',
        since: moved.updatedAt.toISOString(),
      });
    });

    it('shows an intake asking as yours: the waiting batch’s questions, since it was asked', async () => {
      const customerId = randomUUID();
      const asking = await intake(customerId, 'asking');
      await h.store.upsertQuestions(asking.id, [question('Q1', 1)]);
      await h.store.answer(asking.id, [{ questionId: 'Q1', answer: { optionId: 'a' } }], null);
      await tick();
      const batch = await h.store.upsertQuestions(asking.id, [
        question('Q2', 2),
        question('Q3', 2),
        question('Q4', 2),
      ]);
      const [row] = await port.open(customerId);
      expect(row).toMatchObject({
        status: 'asking',
        state: 'yours',
        questionsWaiting: 3,
        proposes: null,
        since: batch[0]?.askedAt.toISOString(),
      });
    });

    it('shows an intake submitted as yours: what it proposes, since it was submitted', async () => {
      const customerId = randomUUID();
      const drafting = await intake(customerId, 'drafting');
      await h.store.addProposal(drafting.id, { proposal: {}, changed: [] });
      await tick();
      const submitted = await h.store.addProposal(drafting.id, {
        proposal: { changeRequests: [{ key: 'C1' }, { key: 'C2' }] },
        changed: [],
        submitted: true,
        verdict: 'proceed',
      });
      const [row] = await port.open(customerId);
      expect(row).toMatchObject({
        status: 'submitted',
        state: 'yours',
        questionsWaiting: 0,
        proposes: 2,
        since: submitted.createdAt.toISOString(),
      });
    });

    it('says a verdict that proposes nothing proposes none', async () => {
      const customerId = randomUUID();
      const drafting = await intake(customerId, 'drafting');
      await h.store.addProposal(drafting.id, {
        proposal: { verdict: 'reject' },
        changed: [],
        submitted: true,
        verdict: 'reject',
      });
      expect((await port.open(customerId))[0]).toMatchObject({ state: 'yours', proposes: 0 });
    });

    it.each([
      'approved',
      'closed',
      'cancelled',
      'failed',
    ] as const)('leaves out an intake %s', async (status) => {
      const customerId = randomUUID();
      await intake(customerId, status);
      expect(await port.open(customerId)).toEqual([]);
    });

    it('lists every open intake of the customer in the order they started, and never another’s', async () => {
      const customerId = randomUUID();
      const first = await intake(customerId, 'asking');
      await tick();
      const second = await intake(customerId, 'reading');
      await intake(randomUUID(), 'asking');
      await intake(customerId, 'approved');
      const rows = await port.open(customerId);
      expect(rows.map((r) => r.intakeId)).toEqual([first.id, second.id]);
      expect(await port.open(randomUUID())).toEqual([]);
    });
  });
}
