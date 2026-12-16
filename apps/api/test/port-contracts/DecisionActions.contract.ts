// The IDecisionActions port CONTRACT (_plans/jev/jev-pilots-implementation.md 7.2, 7.4): an
// action is recorded on its decision's row — only a row of its change request and purpose — at
// most once per decision, and at most once per (change request, purpose, action key), so a second
// park on the same step never acts again while another phase's step does; of two concurrent
// records one is written; settling keeps the first outcome; a record never settled reads back
// with no outcome. Run against the fake in `pnpm check` (DecisionActions.fake.spec.ts) and against
// Prisma on the e2e database (test/e2e/change-requests/decision-actions.contract.e2e.spec.ts).
//
// Every case runs under a purpose of its own (`harness.purpose()`), its decisions claimed through
// the harness's decision log, so rows other runs left in a shared table are never read.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  DecisionAction,
  IDecisionActions,
} from '../../src/change-requests/core/decide/act/ports/DecisionActions.port.js';
import type { IDecisionLog } from '../../src/change-requests/core/decide/ports/DecisionLog.port.js';

export interface DecisionActionsContractHarness {
  actions: IDecisionActions;
  log: IDecisionLog;
  // A purpose no other case or run uses.
  purpose(): string;
  teardown?(): Promise<void>;
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 9, 9, 10, minute));

// A decision of `purpose` about `changeRequestId`, claimed through the log.
async function decisionOf(
  log: IDecisionLog,
  purpose: string,
  changeRequestId: string,
): Promise<string> {
  const id = randomUUID();
  await log.claim({
    id,
    purpose,
    questionVersion: 1,
    mode: 'advise',
    subject: { kind: 'park', key: randomUUID() },
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId,
    correlationId: null,
    questions: [{ id: 'resume_alone_passes', kind: 'noul', instructions: 'Would Resume pass?' }],
    stateSummary: 'reason: a 429',
    state: null,
    createdAt: at(0),
  });
  return id;
}

function action(
  decisionId: string,
  purpose: string,
  changeRequestId: string,
  over: Partial<DecisionAction> = {},
): DecisionAction {
  return {
    decisionId,
    purpose,
    changeRequestId,
    kind: 'resume',
    parkEventId: `cr-${changeRequestId}:41`,
    level: 'phase',
    phaseId: '00000000-0000-4000-8000-0000000000a1',
    stepIndex: 1,
    by: 'system:decisions',
    recordedAt: at(1),
    ...over,
  };
}

export function describeDecisionActionsContract(
  name: string,
  makeHarness: () => Promise<DecisionActionsContractHarness>,
): void {
  describe(`IDecisionActions contract — ${name}`, () => {
    let h: DecisionActionsContractHarness;

    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('records an action on its decision, and reads it back unsettled', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const id = await decisionOf(h.log, purpose, cr);
      expect(await h.actions.record(action(id, purpose, cr))).toEqual({ recorded: true });
      expect(await h.actions.forChangeRequest(cr)).toEqual([
        { ...action(id, purpose, cr), outcome: null, detail: null, settledAt: null },
      ]);
    });

    it('one per decision; one per step of the change request; another phase’s step is its own', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const first = await decisionOf(h.log, purpose, cr);
      const second = await decisionOf(h.log, purpose, cr);
      const third = await decisionOf(h.log, purpose, cr);
      expect(await h.actions.record(action(first, purpose, cr))).toEqual({ recorded: true });
      expect(
        await h.actions.record(action(first, purpose, cr, { stepIndex: 2, recordedAt: at(2) })),
      ).toEqual({ recorded: false, why: 'decision_acted' });
      expect(
        await h.actions.record(
          action(second, purpose, cr, { parkEventId: `cr-${cr}:77`, recordedAt: at(3) }),
        ),
      ).toEqual({ recorded: false, why: 'step_acted' });
      const later = '00000000-0000-4000-8000-0000000000a2';
      expect(
        await h.actions.record(
          action(third, purpose, cr, {
            phaseId: later,
            parkEventId: `cr-${cr}:99`,
            recordedAt: at(4),
          }),
        ),
      ).toEqual({ recorded: true });
      expect((await h.actions.forChangeRequest(cr)).map((a) => [a.decisionId, a.phaseId])).toEqual([
        [first, '00000000-0000-4000-8000-0000000000a1'],
        [third, later],
      ]);
    });

    it('the same step of another change request, or of another purpose, is its own', async () => {
      const purpose = h.purpose();
      const other = h.purpose();
      const cr = randomUUID();
      const crB = randomUUID();
      const a = await decisionOf(h.log, purpose, cr);
      const b = await decisionOf(h.log, purpose, crB);
      const c = await decisionOf(h.log, other, cr);
      expect(await h.actions.record(action(a, purpose, cr))).toEqual({ recorded: true });
      expect(await h.actions.record(action(b, purpose, crB))).toEqual({ recorded: true });
      expect(await h.actions.record(action(c, other, cr))).toEqual({ recorded: true });
    });

    it('needs its decision’s row, of its change request and purpose', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const id = await decisionOf(h.log, purpose, cr);
      expect(await h.actions.record(action(randomUUID(), purpose, cr))).toEqual({
        recorded: false,
        why: 'no_decision',
      });
      expect(await h.actions.record(action(id, purpose, randomUUID()))).toEqual({
        recorded: false,
        why: 'no_decision',
      });
      expect(await h.actions.record(action(id, h.purpose(), cr))).toEqual({
        recorded: false,
        why: 'no_decision',
      });
      expect(await h.actions.forChangeRequest(cr)).toEqual([]);
    });

    it('of two concurrent records on one step, one is written', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const first = await decisionOf(h.log, purpose, cr);
      const second = await decisionOf(h.log, purpose, cr);
      const results = await Promise.all([
        h.actions.record(action(first, purpose, cr)),
        h.actions.record(action(second, purpose, cr, { parkEventId: `cr-${cr}:77` })),
      ]);
      expect(results.filter((r) => r.recorded)).toHaveLength(1);
      expect(results.filter((r) => !r.recorded)).toEqual([{ recorded: false, why: 'step_acted' }]);
      expect(await h.actions.forChangeRequest(cr)).toHaveLength(1);
    });

    it('settles once: the first outcome stays', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const id = await decisionOf(h.log, purpose, cr);
      await h.actions.record(action(id, purpose, cr));
      await h.actions.settle(
        id,
        'stale',
        'the change request is planning, no longer blocked',
        at(5),
      );
      await h.actions.settle(id, 'sent', null, at(6));
      expect(await h.actions.forChangeRequest(cr)).toEqual([
        {
          ...action(id, purpose, cr),
          outcome: 'stale',
          detail: 'the change request is planning, no longer blocked',
          settledAt: at(5),
        },
      ]);
    });

    it('settling a decision with no action does nothing', async () => {
      const purpose = h.purpose();
      const cr = randomUUID();
      const id = await decisionOf(h.log, purpose, cr);
      await h.actions.settle(id, 'sent', null, at(5));
      expect(await h.actions.forChangeRequest(cr)).toEqual([]);
      expect(await h.actions.record(action(id, purpose, cr))).toEqual({ recorded: true });
      expect((await h.actions.forChangeRequest(cr))[0]?.outcome).toBeNull();
    });
  });
}
