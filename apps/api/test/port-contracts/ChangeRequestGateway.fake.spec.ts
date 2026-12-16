// The ChangeRequestGateway contract against its fake — what a consumer's unit
// spec stands on must behave like the real port. The implementation's run is
// test/integration/change-request-gateway.int.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';

import { describeChangeRequestGatewayContract } from './ChangeRequestGateway.contract.js';

describeChangeRequestGatewayContract('FakeChangeRequestGateway', () => {
  const gateway = new FakeChangeRequestGateway();
  return Promise.resolve({
    gateway,
    repositoryId: randomUUID(),
    // The fake names every repository the same.
    repositoryName: 'sample-repo',
    otherRepositoryId: randomUUID(),
    openTicket: (id) => {
      gateway.openTicket(id);
      return Promise.resolve();
    },
    complete: (id) => {
      gateway.setStatus(id, 'completed');
      return Promise.resolve();
    },
  });
});
