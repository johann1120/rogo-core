// The Dispatcher's pass asks `unblock_cr` for what is stuck or parked
// (_plans/dispatcher-keeps-work-moving.md 5.1, 6.7): the interrupted park, once rule 3 of `act.ts`,
// is `unblock_cr`'s `interrupted` row, and these are the cases of rule 3 that belong to the pass —
// the row's own (its bound, its claim, the re-read, the settle) are in
// `test/unit/change-requests/unblock/unblock-service.spec.ts`:
//   - each blocked or stuck change request of the customer is asked once a pass, as
//     `system:dispatcher`; one that is neither, or not the customer's, is not asked;
//   - an hourly start cap does not hold it (it starts nothing); `no_new_work` is passed on; with the
//     switch off nothing is asked;
//   - one failing never stops the rest, and is logged `dispatch.act.failed` with its error.

import { describe, expect, it } from 'vitest';

import type {
  UnblockInput,
  UnblockResult,
} from '../../../src/change-requests/core/ports/Unblock.port.js';
import { CUSTOMER, dispatchRig } from '../../_helpers/dispatch.js';

const BY = 'system:dispatcher';

// An `unblock_cr` that records what it was asked and acts on each.
function unblockOf(fail: ReadonlySet<string> = new Set()) {
  const asked: UnblockInput[] = [];
  return {
    asked,
    unblock: {
      unblock: (input: UnblockInput): Promise<UnblockResult> => {
        asked.push(input);
        if (fail.has(input.changeRequestId)) return Promise.reject(new Error('database down'));
        return Promise.resolve({
          outcome: 'acted',
          action: 'resume_interrupted',
          why: 'interrupted',
          outcomeDetail: null,
        } as unknown as UnblockResult);
      },
    },
  };
}

async function rigWith(unblock: ReturnType<typeof unblockOf>, blocked: () => Promise<string[]>) {
  const rig = await dispatchRig({
    unblock: unblock.unblock,
  });
  rig.deps.parks = { blocked };
  return rig;
}

describe('the pass asks unblock_cr for every parked change request (rule 3, 6.7)', () => {
  it('each blocked one once a pass, as the Dispatcher, one act per repository; one not blocked or not the customer’s is not asked', async () => {
    const u = unblockOf();
    const rig = await rigWith(u, () => Promise.resolve(ids));
    const first = rig.cr(1, { status: 'blocked', readiness: null });
    const second = rig.cr(2, { status: 'blocked', readiness: null });
    // Not blocked: designing.
    rig.cr(3, { status: 'design', readiness: null });
    const ids = [first.id, second.id, 'someone-elses-cr'];
    await rig.store.setActs(CUSTOMER, true, 'operator');
    await rig.service.evaluate(CUSTOMER);
    // One act per repository per pass (5.1): the first acted, so the second, in the same
    // repository, is read this pass and acted on in the next.
    expect(u.asked.map((a) => [a.changeRequestId, a.mode, a.by, a.held])).toEqual([
      [first.id, 'act', BY, null],
      [second.id, 'read', BY, null],
    ]);
    expect(await rig.store.actionsSince(CUSTOMER, new Date(0))).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ kind: 'resume_interrupted' })]),
    );
  });

  it('an hourly start cap does not hold it: asked with nothing held', async () => {
    const u = unblockOf();
    const rig = await rigWith(u, () => Promise.resolve([cr.id]));
    const cr = rig.cr(1, { status: 'blocked', readiness: null });
    rig.deps.settings.maxStartsPerHour = 0;
    await rig.store.setActs(CUSTOMER, true, 'operator');
    await rig.service.evaluate(CUSTOMER);
    expect(u.asked.map((a) => [a.changeRequestId, a.held])).toEqual([[cr.id, null]]);
  });

  it('with the switch off nothing is asked', async () => {
    const u = unblockOf();
    const rig = await rigWith(u, () => Promise.resolve([cr.id]));
    const cr = rig.cr(1, { status: 'blocked', readiness: null });
    await rig.service.evaluate(CUSTOMER);
    expect(u.asked).toEqual([]);
  });

  it('one failing never stops the rest; logged dispatch.act.failed with its error', async () => {
    const lines: { message: string; fields: Record<string, unknown> }[] = [];
    const fail = new Set<string>();
    const u = unblockOf(fail);
    const rig = await rigWith(u, () => Promise.resolve([first.id, second.id]));
    rig.deps.error = (message, fields) => {
      lines.push({ message, fields });
    };
    const first = rig.cr(1, { status: 'blocked', readiness: null });
    const second = rig.cr(2, { status: 'blocked', readiness: null });
    fail.add(first.id);
    await rig.store.setActs(CUSTOMER, true, 'operator');
    await rig.service.evaluate(CUSTOMER);
    expect(u.asked.map((a) => a.changeRequestId)).toEqual([first.id, second.id]);
    expect(lines).toContainEqual({
      message: 'dispatch.act.failed',
      fields: { kind: 'unblock', changeRequestId: first.id, err: expect.any(Error) },
    });
  });

  it('a blocked list that cannot be read: only the stuck ones are asked', async () => {
    const u = unblockOf();
    const rig = await rigWith(u, () => Promise.reject(new Error('database down')));
    rig.cr(1, { status: 'blocked', readiness: null });
    const stuck = rig.cr(2, { status: 'design', readiness: null });
    stuck.state = 'stuck';
    await rig.store.setActs(CUSTOMER, true, 'operator');
    await rig.service.evaluate(CUSTOMER);
    expect(u.asked.map((a) => a.changeRequestId)).toEqual([stuck.id]);
  });
});
