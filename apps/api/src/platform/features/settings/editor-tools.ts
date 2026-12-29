import { actorId } from '../../../shared/core/domain/actor.js';
import type { EditorTools } from '../../core/agent-toolsets/EditorTools.port.js';
import { clearSetting, setSetting, settingHistory, unresolvedSettings } from './settings.routes.js';

export const SETTING_TOOLS = {
  setting_set: {
    effect: 'act',
    description:
      'Set a Rogo setting (`key` and its bounds from settings_read) at a `scope`: `{ level: "global", id: null }`, or a customer or repository and its id. Answers the value in force there.',
    run: (by, { key, ...body }) => setSetting(key, body, actorId(by)),
  },
  setting_clear: {
    effect: 'act',
    description:
      'Remove the value a setting has at exactly one `scope`: the one it inherits is in force again.',
    run: (by, { key, scope }) => clearSetting(key, scope, actorId(by)),
  },
  setting_history: {
    effect: 'read',
    description: 'Every change of one setting, newest first: the scope, before, after and by whom.',
    run: async (_by, { key, limit }) => ({ changes: await settingHistory(key, limit) }),
  },
  settings_unresolved: {
    effect: 'read',
    description:
      'The stored setting values Rogo ignores, each with why: no such setting, another one wins, its scope is gone, or the value is refused.',
    run: async () => ({ unresolved: await unresolvedSettings() }),
  },
} as const satisfies Partial<EditorTools>;
