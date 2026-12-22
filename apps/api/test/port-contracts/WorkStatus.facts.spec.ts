import request from 'supertest';
import { afterEach } from 'vitest';
import { workFactsOf } from '../../src/work-tracking/core/agent-interface/facts.js';
import { namesOf } from '../../src/work-tracking/core/agent-interface/reads.js';
import { FactsWorkStatus } from '../../src/work-tracking/core/agent-interface/work-status.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, TEST_IDS } from '../integration/_setup.js';
import { describeWorkStatusContract } from './WorkStatus.contract.js';

const AUTH = { 'x-test-user': 'auth0|writer' };
const NOW = new Date(Date.now() + 60_000);
const { clientId, customerId, projectId } = TEST_IDS;

afterEach(() => {
  resetAllPorts();
});

describeWorkStatusContract('FactsWorkStatus over the work items line', () => {
  const h = buildTestApp();
  const created = async (body: Record<string, unknown>): Promise<string> => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(AUTH)
      .send({
        clientId,
        customerId,
        description: 'Something',
        projectIds: [projectId],
        kind: 'request',
        ...body,
      });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return (res.body as { data: { id: string } }).data.id;
  };
  return Promise.resolve({
    port: new FactsWorkStatus({ facts: workFactsOf, names: namesOf, now: () => NOW }),
    customerId,
    now: NOW,
    item: ({ title, status, doneWhen }) =>
      created({
        title,
        ...(status !== undefined && { status }),
        ...(doneWhen !== undefined && { acceptanceCriteria: doneWhen.join('\n') }),
      }),
    async changeRequest(workItemId, { title, status, movedAt, covers }) {
      const cr = await seedChangeRequest(h, { title });
      await getWorkItemChangeRequests().link(
        workItemId,
        {
          changeRequestId: cr.id,
          repositoryId: cr.repositoryId,
          covers: (covers ?? []).map((text, index) => ({ id: `DW${String(index + 1)}`, text })),
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      if (status !== undefined && status !== 'draft')
        await setCrFixtureStatus(h.store, cr.id, status);
      const row = h.store.changeRequests.get(cr.id);
      if (row !== undefined) row.updatedAt = movedAt ?? NOW;
      return cr.id;
    },
    async crAfter(id, afterId) {
      const res = await request(h.app)
        .put(`/api/work-items/change-requests/${id}/after/${afterId}`)
        .set(AUTH)
        .send({ customerId, note: null });
      if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    },
    async itemAfter(id, afterId) {
      const res = await request(h.app)
        .put(`/api/work-items/${id}/after/${afterId}`)
        .set(AUTH)
        .send({ customerId, note: null });
      if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    },
  });
});
