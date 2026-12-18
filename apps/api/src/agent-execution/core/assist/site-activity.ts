import { type SiteWorkActivity, siteWorkActivitySchema } from '@rogo/site-api';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { type SiteAskActivity, SiteAskNotFound } from './site-ask-reads.js';
import { SITE_ACTIVITY_EVENT } from './site-filter.js';

export const SITE_ACTIVITY_TOOL = 'site_show_activity';

const time = z.iso.datetime({ offset: true });
const input = z.object({
  since: time.describe('Start of the window, an ISO time with the person’s offset.'),
  until: time
    .optional()
    .describe('End of the window, an ISO time with the offset; now if left out.'),
  title: z.string().trim().min(1).max(80).describe('A short title, such as “This week”.'),
});

export interface SiteActivityToolDeps {
  activity: (sub: string, window: { since: string; until?: string }) => Promise<SiteAskActivity>;
  emit: (sessionKey: string, name: string, payload: SiteWorkActivity) => Promise<void>;
}

function sameTime(a: string, b: string): boolean {
  return new Date(a).getTime() === new Date(b).getTime();
}

export function siteActivityTool(
  conversation: ConversationView,
  callerOf: () => string | null,
  deps: SiteActivityToolDeps,
): SessionToolDefinition {
  return {
    name: SITE_ACTIVITY_TOOL,
    description:
      'Show the person a timeline chart of what changed in the window: one lane per person and one for Rogo, one block per change sized S, M or L. The rows are read again here; pass only the window and a title. Call it after site_work_activity and your short summary.',
    inputSchema: input.shape,
    handler: async (raw) => {
      const sub = callerOf();
      if (!conversation.openedBy || sub !== conversation.openedBy)
        throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      const parsed = input.safeParse(raw);
      if (!parsed.success)
        throw new ToolErrorForModel('INVALID', 'Give since, optionally until, and a title.');
      const { since, until, title } = parsed.data;
      try {
        const window = await deps.activity(sub, { since, ...(until !== undefined && { until }) });
        const payload = siteWorkActivitySchema.parse({
          ...window,
          title,
          since: sameTime(window.since, since) ? since : window.since,
          until: until !== undefined && sameTime(window.until, until) ? until : window.until,
        });
        await deps.emit(conversation.sessionKey, SITE_ACTIVITY_EVENT, payload);
        return { shown: true, changes: payload.rows.length + payload.cut };
      } catch (error) {
        if (error instanceof SiteAskNotFound)
          throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
        getLogger().warn(
          { conversationId: conversation.id, err: error },
          'conversation.site_activity_failed',
        );
        throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
      }
    },
  };
}
