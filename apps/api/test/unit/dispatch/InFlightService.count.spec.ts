import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { getInFlightService } from '../../../src/dispatch/core/in-flight/InFlightService.js';
import { getWorkInFlight } from '../../../src/dispatch/core/ports/WorkInFlight.port.js';
import { getWorkItemChangeRequests } from '../../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../../src/work-tracking/core/work-items/links.js';
import { installCrFixture } from '../../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
} from '../../integration/_setup.js';

afterEach(resetAllPorts);
it('shows ready-to-close work with Done hidden even when its last CR ended months ago, and counts it once', async () => {
  const h = buildTestApp();
  const { clientId, customerId, projectId } = TEST_IDS;
  const made = await request(h.app)
    .post('/api/work-items')
    .set({ 'x-test-user': 'auth0|ada' })
    .send({
      clientId,
      customerId,
      projectIds: [projectId],
      kind: 'request',
      title: 'Finished feature work',
      description: 'A request',
    });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const workItemId = made.body.data.id as string;
  const cr = await seedChangeRequest(h, { status: 'completed' });
  installCrFixture(h.store, {
    crId: cr.id,
    status: 'completed',
    completedAt: new Date(Date.now() - 90 * 86_400_000),
  });
  await getWorkItemChangeRequests().link(
    workItemId,
    {
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      covers: [],
      after: [],
      source: MANUAL_SOURCE,
    },
    EVERYONE,
  );
  const service = getInFlightService();
  const view = await service.view(customerId, null, null, EVERYONE);
  expect(view.items).toEqual([
    expect.objectContaining({ type: 'work_item_ready', id: workItemId, state: 'yours' }),
  ]);
  expect(await service.count(customerId, EVERYONE)).toEqual({
    yours: 0,
    intakes: 0,
    stuck: 0,
    readyToClose: 1,
  });
  expect((await getWorkInFlight().of(customerId, EVERYONE)).view.items).toEqual([]);
});
