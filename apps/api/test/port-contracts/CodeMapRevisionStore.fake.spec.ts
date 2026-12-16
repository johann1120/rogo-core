import { randomUUID } from 'node:crypto';
import { FakeCodeMapRevisionStore } from '../../src/governance/core/code-map-driven-governance/__fakes__/FakeCodeMapRevisionStore.js';
import { FakePublicationTransaction } from '../../src/shared/core/ports/__fakes__/FakePublicationTransaction.js';
import { codeMapRevisionStoreContract } from './CodeMapRevisionStore.contract.js';

codeMapRevisionStoreContract('fake', () =>
  Promise.resolve({
    inTransaction: FakePublicationTransaction.run,
    port: new FakeCodeMapRevisionStore(),
    repositoryId: randomUUID(),
  }),
);
