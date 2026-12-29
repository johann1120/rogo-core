import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { changeHook, hooksOf, redeliverHook, removeHook, testHook } from './bot-hooks.routes.js';

export const BOT_HOOK_TOOLS = {
  hooks_list: {
    effect: 'read',
    description:
      'A System’s hooks (`systemId` from systems_list): the URL, the events, whether it is on, and its latest deliveries. A hook is added on the web, which shows its secret once.',
    run: async (_by, { systemId }) => ({ hooks: await hooksOf(systemId) }),
  },
  hook_change: {
    effect: 'act',
    description: 'Change a hook’s `url` or `events`, or switch it off. What you leave out stays.',
    run: (_by, { systemId, hookId, ...body }) => changeHook(systemId, hookId, body),
  },
  hook_remove: {
    effect: 'act',
    description: 'Delete a hook and the record of its deliveries.',
    run: async (_by, { systemId, hookId }) => {
      await removeHook(systemId, hookId);
      return { removed: hookId };
    },
  },
  hook_test: {
    effect: 'act',
    description: 'Send a hook a ping now, and say what its URL answered.',
    run: (_by, { systemId, hookId }) => testHook(systemId, hookId),
  },
  hook_redeliver: {
    effect: 'act',
    description:
      'Send a hook the events since a time again (at most 100), all of them or only some types or one change request.',
    run: (_by, { systemId, hookId, ...body }) => redeliverHook(systemId, hookId, body),
  },
} as const satisfies Partial<EditorTools>;
