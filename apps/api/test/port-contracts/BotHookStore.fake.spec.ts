import { InMemoryBotHookStore } from '../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';

import { describeBotHookStoreContract } from './BotHookStore.contract.js';

describeBotHookStoreContract('InMemoryBotHookStore', () =>
  Promise.resolve({ store: new InMemoryBotHookStore() }),
);
