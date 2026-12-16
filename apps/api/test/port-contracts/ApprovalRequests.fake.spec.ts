import { InMemoryApprovalRequests } from '../../src/platform/core/agent-approvals/__fakes__/InMemoryApprovalRequests.js';

import { describeApprovalRequestsContract } from './ApprovalRequests.contract.js';

describeApprovalRequestsContract('InMemoryApprovalRequests', () =>
  Promise.resolve({ store: new InMemoryApprovalRequests() }),
);
