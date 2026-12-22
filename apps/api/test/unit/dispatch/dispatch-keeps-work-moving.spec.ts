// The Dispatcher's pass with `next_to_run` and `unblock_cr` in it
// (_plans/dispatcher-keeps-work-moving.md, Phase 5):
// - 5.5, the regression of 2026-11-05: a root the Dispatcher paused at the design stage, out of
//   date, its judge with no model, and an overlapping change request paused behind it. Without
//   `next_to_run` in the pass nothing ever moves (as on prod); with it, the pass redoes the root's
//   detailed design with main taken in, the model error is stored, and once the root runs on and
//   merges the follower resumes;
// - 5.1: ordinary resumes stay on every pass, beside unrelated running work; `unblock_cr` is asked
//   for every stuck change request, and rule 3 is not run beside it;
// - 5.4: waiting work, nothing running, nothing that can act — the stall is recorded once and
//   notified once, naming its root and its action.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DispatchDeps } from '../../../src/dispatch/core/DispatchService.js';
import { NextToRunService } from '../../../src/dispatch/core/NextToRunService.js';
import { FakeActionHistory } from '../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { DispatchPulse } from '../../../src/dispatch/core/pulse.js';
import type { Stall } from '../../../src/dispatch/core/stall.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { FakeDispatcherControl } from '../../../src/shared/core/ports/__fakes__/FakeDispatcherControl.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  dispatchRig,
  REPO,
  type Rig,
} from '../../_helpers/dispatch.js';
import { attachImpactWorker, type ImpactWorkerFixture } from '../../_helpers/impact-worker.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

// A rig whose pass calls `next_to_run` (through its already-locked entry point, as the root wires
// it), with the control's every signal recorded.
const impactWorkers: ImpactWorkerFixture[] = [];

async function rigWith(
  options: { nextToRun: boolean; unblock?: DispatchDeps['unblock'] } & Pick<
    DispatchDeps,
    'recordStall' | 'notifyStall'
  >,
): Promise<{
  rig: Rig;
  control: FakeDispatcherControl;
  history: FakeActionHistory;
  impact: ImpactWorkerFixture;
}> {
  const control = new FakeDispatcherControl();
  const history = new FakeActionHistory();
  const holder: { service?: NextToRunService } = {};
  const rig = await dispatchRig({
    control,
    ...(options.nextToRun && {
      nextToRun: {
        runLocked: (customerId, opts, given) => {
          if (holder.service === undefined) throw new Error('not built');
          return holder.service.runLocked(customerId, opts, given);
        },
      },
    }),
    ...(options.unblock !== undefined && { unblock: options.unblock }),
    ...(options.recordStall !== undefined && { recordStall: options.recordStall }),
    ...(options.notifyStall !== undefined && { notifyStall: options.notifyStall }),
  });
  holder.service = new NextToRunService({
    facts: (customerId) => rig.service.factsAndHeld(customerId, EVERYONE),
    store: rig.store,
    history,
    control,
    starter: rig.deps.starter,
    withActingLock: (_c, act) => act(),
    customerOf: () => Promise.resolve(CUSTOMER),
    maxRedos: 2,
    now: () => new Date(),
  });
  const impact = attachImpactWorker(rig);
  impactWorkers.push(impact);
  return { rig, control, history, impact };
}

beforeEach(async () => {
  registerModelCompletion(new FakeModelCompletion());
  registerModelUses(new FakeModelUses());
  registerAskLog(new FakeAskLog());
  // No model for the judge: every judgement is `no_model`, as on prod since 2026-10-08.
  configureAsk({ defaultModel: null, timeoutMs: 2000, captureContent: false });
  registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
});

afterEach(async () => {
  await Promise.all(impactWorkers.splice(0).map((worker) => worker.stop()));
  resetModelCompletion();
  resetAskLog();
  resetFunctionalAreaStore();
});

// CR-15 implements payments; CR-17's implementation release passed but its first code phase has
// not begun. Historical pauses hold it for CR-15 and CR-16 behind it. These are existing pause
// records, not new pauses of an unreleased design (which the Dispatcher now refuses to make).
async function theStall(rig: Rig) {
  await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
  const first = rig.cr(15, {
    status: 'implementation',
    declared: ['payments'],
    basis: { baseSha: rig.init, startedAt: '2026-11-03T23:40:52.000Z' },
  });
  const root = rig.cr(17, {
    status: 'design_review',
    stop: { after: 'detailed_design', stoppedAt: null, releasedAt: '2026-11-03T23:40:56.000Z' },
    declared: ['refunds'],
    basis: { baseSha: rig.init, startedAt: '2026-11-03T23:40:55.000Z' },
  });
  const follower = rig.cr(16, {
    status: 'implementation',
    declared: ['refunds'],
    basis: { baseSha: rig.init, startedAt: '2026-11-05T01:20:23.000Z' },
  });
  await rig.store.recordDispatcherPause({
    changeRequestId: root.id,
    customerId: CUSTOMER,
    waitsFor: [first.id],
  });
  await rig.store.recordDispatcherPause({
    changeRequestId: follower.id,
    customerId: CUSTOMER,
    waitsFor: [root.id],
  });
  await rig.service.evaluate(CUSTOMER);
  rig.gateway.setStatus(first.id, 'completed');
  first.done = { merged: false, prUrl: 'https://example.com/pull/15', mergeSha: null };
  const mergeSha = rig.baseMoves.merge(REPO, [['payments/charge.ts']], undefined, first.id);
  await rig.baseMoves.refresh(REPO);
  return { first, root, follower, mergeSha };
}

describe('the regression of 2026-11-05 (5.5)', () => {
  it('without next_to_run in the pass, nothing ever moves: the root waits for a redo nobody sends', async () => {
    const { rig, control, impact } = await rigWith({ nextToRun: false });
    const { root, follower } = await theStall(rig);
    for (let pass = 0; pass < 3; pass += 1) {
      await rig.service.evaluate(CUSTOMER);
      await impact.run();
    }
    expect(control.redos).toEqual([]);
    expect(rig.store.judgements.filter((j) => j.changeRequestId === root.id)).toMatchObject([
      { verdict: 'no_model' },
    ]);
    expect(
      rig.store.pauses
        .filter((p) => p.resumedAt === null)
        .map((p) => p.changeRequestId)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([root.id, follower.id].toSorted((a, b) => a.localeCompare(b)));
  });

  it('with it, the pass redoes the root’s detailed design itself, once; the follower resumes once the root no longer holds it', async () => {
    const { rig, control, history, impact } = await rigWith({ nextToRun: true });
    const { root, follower, mergeSha } = await theStall(rig);
    await rig.service.evaluate(CUSTOMER);
    await impact.run();
    await rig.service.evaluate(CUSTOMER);
    // The model error is stored on the judgement (and raised by the model-uses check, Phase 1).
    expect(rig.store.judgements.filter((j) => j.changeRequestId === root.id)).toMatchObject([
      { verdict: 'no_model' },
    ]);
    expect(control.redos).toEqual([
      { changeRequestId: root.id, step: 'detailed_design', by: 'system:dispatcher', note: null },
    ]);
    expect((await history.of(root.id)).find((e) => e.claimKey !== null)).toMatchObject({
      action: 'redo',
      outcome: 'done',
    });
    // A second pass on the same landed head sends nothing again.
    await rig.service.evaluate(CUSTOMER);
    expect(control.redos).toHaveLength(1);

    // The redo took main in: the root's basis is the merge. It is current now and resumes.
    root.basis = { ...root.basis, baseSha: mergeSha };
    await rig.service.evaluate(CUSTOMER);
    expect(control.sent.filter((s) => s.signal === 'resume').map((s) => s.changeRequestId)).toEqual(
      [root.id],
    );
    // The root runs, overlapping the follower: it stays paused. Once the root merges, it resumes.
    rig.gateway.setStatus(root.id, 'completed');
    root.done = { merged: false, prUrl: 'https://example.com/pull/17', mergeSha: null };
    const rootMerge = rig.baseMoves.merge(REPO, [['refunds/refund.ts']], undefined, root.id);
    await rig.baseMoves.refresh(REPO);
    follower.basis = { ...follower.basis, baseSha: rootMerge };
    await rig.service.evaluate(CUSTOMER);
    expect(
      control.sent.filter((s) => s.signal === 'resume').map((s) => s.changeRequestId),
    ).toContain(follower.id);
  });
});

describe('the pass with unblock_cr (5.1)', () => {
  it('keeps the ordinary resume on every pass, beside unrelated running work', async () => {
    const { rig, control } = await rigWith({ nextToRun: true });
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const first = rig.cr(40, {
      status: 'implementation',
      declared: ['payments'],
      basis: { baseSha: rig.init, startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const later = rig.cr(41, {
      status: 'implementation',
      declared: ['refunds'],
      basis: { baseSha: rig.init, startedAt: '2026-09-29T09:00:00.000Z' },
    });
    // Unrelated work that keeps running throughout.
    rig.cr(42, {
      status: 'implementation',
      declared: ['ledger'],
      basis: { baseSha: rig.init, startedAt: '2026-09-29T07:00:00.000Z' },
    });
    await rig.service.evaluate(CUSTOMER);
    expect(control.sent.map((s) => [s.signal, s.changeRequestId])).toEqual([['pause', later.id]]);
    // CR-40 ends without merging anything: CR-41 waits for nothing and nothing landed.
    rig.gateway.setStatus(first.id, 'cancelled');
    await rig.service.evaluate(CUSTOMER);
    expect(control.sent.map((s) => [s.signal, s.changeRequestId])).toEqual([
      ['pause', later.id],
      ['resume', later.id],
    ]);
  });

  it('asks unblock_cr for every stuck change request and leaves rule 3 to it', async () => {
    const asked: string[] = [];
    const { rig } = await rigWith({
      nextToRun: true,
      unblock: {
        unblock: (input) => {
          asked.push(input.changeRequestId);
          return Promise.resolve({
            outcome: 'nothing',
            action: 'wait',
            why: 'grace',
            outcomeDetail: null,
          } as never);
        },
      },
    });
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const stuck = rig.cr(30, { status: 'design', declared: ['ledger'] });
    stuck.state = 'stuck';
    rig.cr(31, { status: 'design', declared: ['payments'] });
    await rig.service.evaluate(CUSTOMER);
    expect(asked).toEqual([stuck.id]);
  });
});

describe('a stall (5.4)', () => {
  it('records it once and notifies once, naming the root and its action, while nothing runs', async () => {
    const pulse = new DispatchPulse();
    const notified: Stall[] = [];
    const { rig, impact } = await rigWith({
      nextToRun: true,
      recordStall: (customerId, stall, at) => pulse.recordStall(customerId, stall, at),
      notifyStall: (stall) => {
        notified.push(stall);
        return Promise.resolve();
      },
    });
    const { root, follower } = await theStall(rig);
    // Both paused, as the in-flight view reads a paused run.
    root.state = 'paused';
    follower.state = 'paused';
    // The root's code is committed: its redo needs a person's approval, so nothing can act.
    root.changed = [{ areaId: 'refunds', files: 2 }];
    await rig.service.evaluate(CUSTOMER);
    await impact.run();
    await rig.service.evaluate(CUSTOMER);
    await rig.service.evaluate(CUSTOMER);
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({ changeRequestId: root.id });
    expect(notified[0]?.action).toContain('a person approves');
    expect(pulse.stalls()).toHaveLength(1);
  });
});
