import type { EditorTools } from '../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { releaseUnmerged, setDispatchActs } from './dispatch.routes.js';

export const DISPATCH_EDITOR_TOOLS = {
  dispatch_settings_set: {
    effect: 'act',
    description:
      'Turn the Dispatcher on or off for a customer (`acts`): on, it starts drafts whose turn has come; off, it only reports. Answers its report. dispatch_report shows the setting now.',
    run: (by, body, viewer) => setDispatchActs(body, actorId(by), viewer),
  },
  dispatch_release: {
    effect: 'act',
    description:
      'Let the work behind a finished change request go on although it never merged, as the Dashboard’s Release does.',
    run: async (_by, body, viewer) => {
      await releaseUnmerged(body, viewer);
      return { released: true };
    },
  },
} as const satisfies Partial<EditorTools>;
