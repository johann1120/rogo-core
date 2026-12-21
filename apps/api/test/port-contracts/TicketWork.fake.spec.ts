import { randomUUID } from 'node:crypto';

import { FakeTicketWork } from '../../src/product/core/ports/__fakes__/FakeTicketWork.js';
import { describeTicketWorkContract } from './TicketWork.contract.js';

describeTicketWorkContract('FakeTicketWork', () => {
  const work = new FakeTicketWork();
  const systemId = randomUUID();
  const customerId = randomUUID();
  work.proposers.set(systemId, { id: systemId, active: true, proposalsCustomerId: customerId });
  return Promise.resolve({
    work,
    systemId,
    customerId,
    projectId: randomUUID(),
    accept: (proposalId) => {
      const workItemId = randomUUID();
      work.decide(proposalId, 'accepted', workItemId);
      const draft = work.drafts.find(
        (row) => work.proposalOfKey(systemId, row.key)?.id === proposalId,
      );
      if (!draft) throw new Error('No draft');
      work.items.set(workItemId, {
        id: workItemId,
        displayNumber: 'BUG-1',
        title: draft.title,
        description: draft.description,
        projectIds: [draft.projectId],
        createdAt: new Date(),
        proposalId,
        proposalKey: draft.key,
        opId: `proposal:${proposalId}`,
      });
      work.statuses.set(workItemId, {
        workItem: {
          id: workItemId,
          displayNumber: 'BUG-1',
          status: 'todo',
          link: 'http://web.test/work-items?item=BUG-1',
        },
        changeRequests: [],
      });
      return Promise.resolve({ workItemId });
    },
    decline: (proposalId) => {
      work.decide(proposalId, 'declined');
      return Promise.resolve();
    },
    changeRequestOn: (workItemId, changeRequest) => {
      const status = work.statuses.get(workItemId);
      if (status === undefined) throw new Error('no such work item');
      work.statuses.set(workItemId, {
        ...status,
        changeRequests: [...status.changeRequests, changeRequest],
      });
      return Promise.resolve();
    },
  });
});
