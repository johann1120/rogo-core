// Settings owned by the `target-chat` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const TARGET_CHAT_IDLE_MINUTES = defineSetting({
  key: 'target-chat.idleMinutes',
  owner: 'target-chat',
  formerly: ['talking-to-a-target.idleMinutes'],
  kind: 'integer',
  description:
    'How many minutes a target chat may go without a message before it is closed and its ' +
    'session slot and folder are freed. 0 turns the sweep off.',
  default: 30,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'TARGET_CHAT_IDLE_MINUTES',
});

export const TARGET_CHAT_SWEEP_INTERVAL_MS = defineSetting({
  key: 'target-chat.sweepIntervalMs',
  owner: 'target-chat',
  formerly: ['talking-to-a-target.sweepIntervalMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, idle target chats are checked and closed. 0 turns the sweep off.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'TARGET_CHAT_SWEEP_INTERVAL_MS',
});
