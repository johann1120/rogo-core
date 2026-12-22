import { afterEach } from 'vitest';

import { readCrStateView } from '../../src/change-requests/core/pipeline/read-cr-state-view.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { getTicketWork } from '../../src/product/core/ports/TicketWork.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, TEST_IDS } from '../integration/_setup.js';
import { describeTicketWorkContract } from './TicketWork.contract.js';

const ada = person('ada@example.com');
const { customerId, projectId } = TEST_IDS;

afterEach(resetAllPorts);

describeTicketWorkContract('ComposedTicketWork on work-tracking and change requests', async () => {
  const h = buildTestApp();
  const system = await h.systems.add({
    name: 'Ticket boards',
    auth0ClientId: 'ticket-boards-client',
    customerId,
    createdBy: null,
  });
  return {
    work: getTicketWork(),
    systemId: system.id,
    customerId,
    projectId,
    accept: async (proposalId) => {
      const filed = await getWorkItemProposals().accept(ada, customerId, proposalId, {}, EVERYONE);
      if (filed.workItem === null) throw new Error(filed.filingError ?? 'not filed');
      return { workItemId: filed.workItem.id };
    },
    decline: async (proposalId) => {
      await getWorkItemProposals().decline(ada, customerId, proposalId, EVERYONE);
    },
    changeRequestOn: async (workItemId, changeRequest) => {
      const cr = await seedChangeRequest(h, {
        status: changeRequest.status,
        ...(changeRequest.prUrl !== null && { prUrl: changeRequest.prUrl }),
      });
      const view = await readCrStateView(cr.id);
      if (view === null) throw new Error('missing fixture view');
      const next = structuredClone(view.state);
      next.seq += 1;
      next.position = {
        ...next.position,
        activityType: changeRequest.stage === 'code' ? 'developer' : next.position.activityType,
      };
      await getCrStateProjection().project(next, 'corr');
      await getWorkItemChangeRequests().link(
        workItemId,
        {
          changeRequestId: cr.id,
          repositoryId: cr.repositoryId,
          covers: [],
          after: [],
          source: { feature: 'spec', id: null },
        },
        EVERYONE,
      );
    },
  };
});
