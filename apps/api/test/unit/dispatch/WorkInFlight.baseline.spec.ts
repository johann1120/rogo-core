// The Dispatcher must keep its fresh read and explicit unmerged option.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPipelineView } from '../../../src/change-requests/core/ports/PipelineView.port.js';
import { getWorkInFlight } from '../../../src/dispatch/core/ports/WorkInFlight.port.js';
import { installCrFixture } from '../../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
} from '../../integration/_setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

describe('WorkInFlight baseline', () => {
  it('only includes completed, integrated, unseen unmerged work when explicitly asked', async () => {
    const h = buildTestApp();
    const active = await seedChangeRequest(h, { status: 'design' });
    const completed = await seedChangeRequest(h, { status: 'completed' });
    const recordId = randomUUID();
    const at = new Date();
    h.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: completed.id,
      phaseId: null,
      activityType: 'cr_closer',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: { stepKey: 'default-cr-11--cr_closer/cycle-1' },
      outputData: { integrated: true, merged: false, prUrl: 'https://example.com/pull/1' },
      errorMessage: null,
      correlationId: null,
      deliveredSha: null,
      lastProgressAt: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    installCrFixture(h.store, {
      crId: completed.id,
      status: 'completed',
      completedAt: new Date(Date.now() - 45 * 86_400_000),
      records: [
        {
          id: recordId,
          activityType: 'cr_closer',
          status: 'success',
          stepKey: 'default-cr-11--cr_closer/cycle-1',
          outputData: { integrated: true, merged: false, prUrl: 'https://example.com/pull/1' },
        },
      ],
    });
    const read = vi.spyOn(getPipelineView(), 'inFlight');
    const port = getWorkInFlight();
    const ids = async (options?: Parameters<typeof port.of>[2]) =>
      (await port.of(TEST_IDS.customerId, EVERYONE, options)).view.items
        .map((row) => row.id)
        .toSorted((a, b) => a.localeCompare(b));
    expect(await ids()).toEqual([active.id]);
    expect(read.mock.lastCall?.[0]).not.toHaveProperty('unmerged');
    expect(await ids({ unmerged: { seen: [] } })).toEqual(
      [active.id, completed.id].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(read.mock.lastCall?.[0].unmerged).toEqual({ seen: [] });
    expect(await ids({ unmerged: { seen: [completed.id] } })).toEqual([active.id]);
    expect(await ids()).toEqual([active.id]);
  });
});
