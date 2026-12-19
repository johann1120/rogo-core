import { mockupProposalSchema } from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import { person } from '../../../shared/core/domain/actor.js';
import { mockupErrors } from '../../../work-tracking/core/domain/mockup.js';
import {
  AttachmentRefusedError,
  type Attachments,
  agentFileOwner,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { SITE_MOCKUP_EVENT } from './site-filter.js';

export const SITE_MOCKUP_TOOL = 'site_show_mockup';

const TITLE_MAX = 80;

export interface SiteMockupDeps {
  emit: (sessionKey: string, name: string, payload: unknown) => Promise<unknown>;
  attachments?: () => Pick<Attachments, 'upload' | 'link' | 'unlink'>;
}

const notFound = () => new ToolErrorForModel('NOT_FOUND', 'Not found.');

export function siteMockupTool(
  conversation: ConversationView,
  callerOf: () => string | null,
  deps: SiteMockupDeps,
): SessionToolDefinition | null {
  const { customerId, openedBy } = conversation;
  if (customerId === null || openedBy === null) return null;
  return {
    name: SITE_MOCKUP_TOOL,
    description:
      'Show the person a realistic before and after screen: one complete HTML document, in the product’s look, marked data-mockup="before" and data-mockup="after". It appears in the conversation; it returns the fileId, which site_file_attach can keep with a request.',
    inputSchema: mockupProposalSchema.shape,
    handler: async (raw) => {
      if (callerOf() !== openedBy) throw notFound();
      const parsed = mockupProposalSchema.safeParse(raw);
      if (!parsed.success)
        throw new ToolErrorForModel('INVALID', 'Send { title, html } with one HTML document.');
      const title = parsed.data.title.trim();
      if (title.length === 0 || title.length > TITLE_MAX)
        throw new ToolErrorForModel(
          'INVALID',
          `Keep the title to ${String(TITLE_MAX)} characters.`,
        );
      const repairs = mockupErrors({ html: parsed.data.html });
      if (repairs.length > 0) throw new ToolErrorForModel('INVALID', repairs.join(' '));
      const attachments = (deps.attachments ?? getAttachments)();
      let fileId: string;
      try {
        const file = await attachments.upload(person(openedBy), {
          customerId,
          filename: `${title}.html`,
          contentType: 'text/html',
          content: Buffer.from(parsed.data.html, 'utf8'),
        });
        fileId = file.id;
      } catch (error) {
        if (error instanceof AttachmentRefusedError)
          throw new ToolErrorForModel('INVALID', error.message);
        throw error;
      }
      const owner = agentFileOwner(conversation.id, fileId);
      await attachments.link(customerId, owner, [fileId]);
      try {
        await deps.emit(conversation.sessionKey, SITE_MOCKUP_EVENT, { fileId, title });
      } catch (error) {
        await attachments.unlink(owner, [fileId]).catch((unlinkError: unknown) => {
          getLogger().warn(
            { conversationId: conversation.id, err: unlinkError },
            'conversation.site_mockup_unlink_failed',
          );
        });
        throw error;
      }
      return { shown: true, fileId };
    },
  };
}
