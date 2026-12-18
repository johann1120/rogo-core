import { InMemoryOrgSetup } from '../../src/organization/core/ports/__fakes__/InMemoryOrgSetup.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { describeOrgSetupContract } from './OrgSetup.contract.js';

describeOrgSetupContract('fake', () => new InMemoryOrgSetup(createInMemoryStore()));
