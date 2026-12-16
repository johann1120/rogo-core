// The IAgentSessionLog contract against its fake — part of `pnpm check`.

import { FakeAgentSessionLog } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describeAgentSessionLogContract } from './AgentSessionLog.contract.js';

describeAgentSessionLogContract('FakeAgentSessionLog', () =>
  Promise.resolve({ log: new FakeAgentSessionLog(createInMemoryStore()) }),
);
