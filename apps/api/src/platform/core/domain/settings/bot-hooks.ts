// Settings owned by the `bot-hooks` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const BOT_HOOK_DISPATCH_MS = defineSetting({
  key: 'bot-hooks.botHookDispatchMs',
  owner: 'bot-hooks',
  formerly: ['serving-bots.botHookDispatchMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, due bot hook deliveries are posted, one pass at a time across ' +
    'processes. 0 turns the dispatcher off.',
  default: 5000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'BOT_HOOK_DISPATCH_MS',
});
