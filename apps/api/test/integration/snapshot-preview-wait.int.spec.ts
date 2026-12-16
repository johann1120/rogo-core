// `CrSnapshot.previewWait` as the in-memory snapshot service assembles it
// (_plans/rogo-preview-cap-and-build.md, 4.2): this CR's `waiting` lease row
// at `preview_deploy` (status `final_review`), the LIVE holders and the LIVE
// limit — a fresh tab during an existing wait says who it waits for.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import {
  registerPreviewLeaseStore,
  resetPreviewLeaseStore,
} from '../../src/change-requests/core/ports/PreviewLeaseStore.port.js';
import { PREVIEW_MAX_CONCURRENT } from '../../src/platform/core/domain/settings/review-and-ship.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { TestPreviewLeases } from '../_helpers/store-facts.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

describe('CrSnapshot.previewWait (fake snapshot service)', () => {
  let h: TestHarness;
  let leases: TestPreviewLeases;

  beforeEach(() => {
    h = buildTestApp();
    leases = new TestPreviewLeases((id) => {
      const cr = h.store.changeRequests.get(id);
      return { repositoryName: 'rogo-mvp', number: cr?.crNumber ?? 0 };
    });
    registerPreviewLeaseStore(leases);
  });
  afterEach(() => {
    resetAllPorts();
    resetPreviewLeaseStore();
  });

  // Two CRs hold the only slots, a third waits at `preview_deploy`.
  async function waitingBehindTwo(): Promise<{ waiter: string; holders: string[] }> {
    await h.settings.override(PREVIEW_MAX_CONCURRENT, 2);
    const first = await seedChangeRequest(h, { status: 'final_review' });
    const second = await seedChangeRequest(h, { status: 'final_review' });
    const waiter = await seedChangeRequest(h, { status: 'final_review' });
    for (const cr of [first, second, waiter]) {
      await leases.tryAcquire({
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        workflowId: `wf-${cr.id}`,
        max: 2,
      });
    }
    for (const cr of [first, second, waiter]) installStoredCrFixture(h.store, cr.id);
    const projection = h.store.crProjections.get(waiter.id);
    if (projection === undefined) throw new Error('missing waiter projection');
    const step = Object.entries(projection.state.steps).find(
      ([, candidate]) => candidate.activityType === 'preview_deploy',
    );
    if (step === undefined) throw new Error('missing preview step');
    projection.state.position = {
      ...projection.state.position,
      crStepKey: step[0],
      crStepIndex: step[1].stepIndex,
      activityType: 'preview_deploy',
      cycle: 1,
    };
    projection.state.park = {
      id: 'preview-wait',
      kind: 'preview_wait',
      cause: { kind: 'infrastructure', code: 'preview_capacity' },
      reasonRef: null,
      stepKey: step[0],
      cycle: 1,
      since: new Date().toISOString(),
      allowedInputs: ['preview_available', 'cancel'],
      sourceRef: null,
    };
    return { waiter: waiter.id, holders: [first.id, second.id] };
  }

  it('a waiting CR at final_review carries the live holders, the live limit and since', async () => {
    const { waiter, holders } = await waitingBehindTwo();
    const snapshot = await getCrSnapshotService().getSnapshot(waiter, null);
    const row = leases.rows.get(waiter);
    expect(snapshot?.previewWait).toEqual({
      holders: holders.map((id) => ({
        changeRequestId: id,
        repositoryName: 'rogo-mvp',
        number: h.store.changeRequests.get(id)?.crNumber,
      })),
      max: 2,
      since: row?.requestedAt.toISOString(),
    });
  });

  it('holders and the limit are read live, not frozen at the wait', async () => {
    const { waiter, holders } = await waitingBehindTwo();
    await leases.release(holders[0] ?? '');
    await h.settings.override(PREVIEW_MAX_CONCURRENT, 3);
    const snapshot = await getCrSnapshotService().getSnapshot(waiter, null);
    expect(snapshot?.previewWait?.holders.map((x) => x.changeRequestId)).toEqual([holders[1]]);
    expect(snapshot?.previewWait?.max).toBe(3);
  });

  it('a held lease is null — the wait is over', async () => {
    const { waiter, holders } = await waitingBehindTwo();
    await leases.release(holders[0] ?? '');
    await leases.tryAcquire({
      changeRequestId: waiter,
      repositoryId: 'r',
      workflowId: `wf-${waiter}`,
      max: 2,
    });
    const snapshot = await getCrSnapshotService().getSnapshot(waiter, null);
    expect(snapshot?.previewWait).toBeNull();
    // A holder's own snapshot never says it waits.
    const holder = await getCrSnapshotService().getSnapshot(holders[1] ?? '', null);
    expect(holder?.previewWait).toBeNull();
  });

  it('no lease store wired: the snapshot still assembles, with no wait', async () => {
    const cr = await seedChangeRequest(h, { status: 'final_review' });
    resetPreviewLeaseStore();
    const snapshot = await getCrSnapshotService().getSnapshot(cr.id, null);
    expect(snapshot?.previewWait).toBeNull();
  });
});
