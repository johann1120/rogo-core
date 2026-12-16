import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { MergeOrderService } from '../../../src/change-requests/core/merge-order/MergeOrderService.js';
import type { MergeOrderNotice } from '../../../src/change-requests/core/ports/MergeOrders.port.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { writeMergeOrderSignal } from '../../../src/change-requests/features/merge-order-signal.js';
import { InMemorySignalOutbox } from '../../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const REPO = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const at = (minute: number) => `2026-11-10T12:${String(minute).padStart(2, '0')}:00.000Z`;
async function fixture() {
  const memory = createInMemoryStore();
  memory.repositories.set(REPO, {
    id: REPO,
    projectId: REPO,
    name: 'repo',
    description: null,
    repoUrl: 'file:///repo.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date(at(0)),
    updatedAt: new Date(at(0)),
  });
  const crs = new FakeChangeRequestService(memory);
  const a = await crs.create({ repositoryId: REPO, title: 'First', requirements: 'first' });
  const b = await crs.create({ repositoryId: REPO, title: 'Second', requirements: 'second' });
  const [left, right] = [a.id, b.id].toSorted((x, y) => x.localeCompare(y));
  if (left === undefined || right === undefined) throw new Error('missing pair');
  const store = new FakeCrStore(memory);
  const outbox = new InMemorySignalOutbox();
  const service = new MergeOrderService({
    store,
    notify: (notice) => writeMergeOrderSignal(outbox, notice),
  });
  const pair = {
    pairKey: `${left}:${right}`,
    leftChangeRequestId: left,
    leftRef: 'CR-16',
    rightChangeRequestId: right,
    rightRef: 'CR-21',
    degree: 3 as const,
    reason: 'shared dependency',
    evidenceDigest: 'evidence-1',
    scoredAt: at(1),
  };
  const input = (minute: number, includePair = true) => ({
    customerId: CUSTOMER,
    changeRequestIds: [left, right],
    pairs: includePair ? [pair] : [],
    at: new Date(at(minute)),
  });
  async function move(id: string, status: CrStatus, minute: number) {
    const read = await store.read(id);
    if (read === null) throw new Error('missing CR');
    const state = createCrState({
      crId: id,
      generation: read.generation,
      steps: {
        'cr/current': {
          stepIndex: 0,
          kind: 'activity',
          activityType: status === 'final_review' ? 'cr_reviewer' : 'developer',
          statusOnEntry: status,
          status: 'running',
          cycle: 1,
        },
      },
    });
    state.seq = (read.view.progress?.state.seq ?? 0) + 1;
    state.position = {
      ...state.position,
      crStepKey: 'cr/current',
      crStepIndex: 0,
      activityType: status === 'final_review' ? 'cr_reviewer' : 'developer',
      cycle: 1,
    };
    await store.apply(
      id,
      {
        generation: read.generation,
        version: read.version,
        opId: `move:${id}:${String(state.seq)}`,
      },
      {
        kind: 'progressWritten',
        mode: 'project',
        state,
        at: at(minute),
        correlationId: 'merge-order',
      },
    );
  }
  const order = async (id = left) => (await store.read(id))?.view.mergeOrders?.[0];
  await move(left, 'implementation', 0);
  await move(right, 'implementation', 0);
  return { memory, store, outbox, service, pair, input, move, order, left, right };
}

describe('overlapping work merge priority', () => {
  it('records a pending pair on both CRs, tells both once and repeats without writing', async () => {
    const f = await fixture();
    expect(await f.service.reconcile(f.input(2))).toBe(2);
    expect(await f.order()).toMatchObject({ firstChangeRequestId: null, decidedAt: null });
    expect(await f.order(f.right)).toEqual(await f.order());
    expect(
      f.outbox.rows
        .map((row) => row.changeRequestId)
        .toSorted((x, y) => (x ?? '').localeCompare(y ?? '')),
    ).toEqual([f.left, f.right]);
    expect(await f.service.reconcile(f.input(3))).toBe(0);
    expect(f.outbox.rows).toHaveLength(2);
  });

  it('fixes first-to-review after a member leaves running, even when the stored score falls', async () => {
    const f = await fixture();
    await f.service.reconcile(f.input(2));
    await f.move(f.right, 'final_review', 3);
    await f.move(f.left, 'final_review', 4);
    await f.service.reconcile(f.input(5, false));
    expect(await f.order()).toMatchObject({ firstChangeRequestId: f.right, decidedAt: at(5) });
    expect(await f.order(f.right)).toEqual(await f.order());
    expect(f.outbox.rows).toHaveLength(4);
    await f.service.reconcile(f.input(6, false));
    expect(f.outbox.rows).toHaveLength(4);
  });

  it('keeps an already waiting review first when a scored candidate joins its code window', async () => {
    const f = await fixture();
    await f.move(f.left, 'final_review', 0);
    await f.service.reconcile(f.input(2));
    expect(await f.order()).toMatchObject({ firstChangeRequestId: f.left });
  });

  it('records the stable-id tie explicitly when both legacy review arrivals are unavailable', async () => {
    const f = await fixture();
    await f.move(f.left, 'final_review', 0);
    await f.move(f.right, 'final_review', 0);
    for (const id of [f.left, f.right]) {
      const row = f.memory.crDocuments.get(id);
      if (row === undefined) throw new Error('missing legacy CR');
      const view = { ...row.view };
      delete view.reviewArrivals;
      f.memory.crDocuments.set(id, { ...row, view });
    }
    await f.service.reconcile(f.input(2));
    expect(await f.order()).toMatchObject({
      firstChangeRequestId: f.left,
      basis: 'unrecorded_review',
    });
  });

  it('keeps an older unrecorded review ahead of a newly recorded review', async () => {
    const f = await fixture();
    await f.move(f.left, 'final_review', 0);
    const row = f.memory.crDocuments.get(f.left);
    if (row === undefined) throw new Error('missing legacy CR');
    const view = { ...row.view };
    delete view.reviewArrivals;
    f.memory.crDocuments.set(f.left, { ...row, view });
    await f.move(f.right, 'final_review', 2);
    await f.service.reconcile(f.input(3));
    expect(await f.order()).toMatchObject({
      firstChangeRequestId: f.left,
      basis: 'unrecorded_review',
    });
  });

  it('does not lose a review reached between scoring and reconciliation', async () => {
    const f = await fixture();
    await f.move(f.right, 'final_review', 2);
    await f.move(f.right, 'implementation', 3);
    await f.service.reconcile(f.input(4));
    expect(await f.order()).toMatchObject({ firstChangeRequestId: f.right });
  });

  it('keeps an existing priority fixed across revisions and competing evaluations', async () => {
    const f = await fixture();
    await Promise.all([f.service.reconcile(f.input(2)), f.service.reconcile(f.input(2))]);
    await f.move(f.left, 'final_review', 3);
    await f.service.reconcile(f.input(4, false));
    await f.move(f.left, 'implementation', 5);
    await f.move(f.right, 'final_review', 6);
    await f.service.reconcile(f.input(7));
    expect(await f.order()).toMatchObject({ firstChangeRequestId: f.left });
    expect(await f.order(f.right)).toEqual(await f.order());
  });

  it('repairs a notification interruption after persistence without repeating a signal', async () => {
    const f = await fixture();
    const notify = vi
      .fn<(notice: MergeOrderNotice) => Promise<void>>()
      .mockRejectedValueOnce(new Error('outbox unavailable'))
      .mockImplementation((notice) => writeMergeOrderSignal(f.outbox, notice));
    const service = new MergeOrderService({ store: f.store, notify });
    await expect(service.reconcile(f.input(2))).rejects.toThrow('outbox unavailable');
    expect(await f.order(f.right)).toEqual(await f.order());
    await service.reconcile(f.input(3));
    expect(f.outbox.rows).toHaveLength(2);
  });

  it('stamps each actual review entry once, preserving prior visits for comparisons', async () => {
    const f = await fixture();
    await f.move(f.left, 'final_review', 2);
    await f.move(f.left, 'final_review', 3);
    await f.move(f.left, 'implementation', 4);
    await f.move(f.left, 'final_review', 5);
    expect((await f.store.read(f.left))?.view.reviewArrivals?.map((arrival) => arrival.at)).toEqual(
      [at(2), at(5)],
    );
  });

  it('refuses a direct reversal of a fixed canonical priority', async () => {
    const f = await fixture();
    await f.move(f.left, 'final_review', 2);
    await f.service.reconcile(f.input(3));
    const read = await f.store.read(f.left);
    const saved = await f.order();
    if (read === null || saved === undefined) throw new Error('missing priority');
    await expect(
      f.store.apply(
        f.left,
        { generation: read.generation, version: read.version, opId: 'reverse' },
        {
          kind: 'mergeOrderRecorded',
          order: { ...saved, firstChangeRequestId: f.right },
        },
      ),
    ).rejects.toThrow('cannot reverse');
  });
});
