import { mockupProposalSchema } from '@rogo/api-schemas';

import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { mockupErrors } from '../../../work-tracking/core/domain/mockup.js';
import { AttachmentRefusedError } from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { SITE_MOCKUP_EVENT } from './picture-events.js';
import type { ShowPicture } from './picture-upload.js';

export const SITE_MOCKUP_TOOL = 'site_show_mockup';

const TITLE_MAX = 80;

export function siteMockupTool(
  writer: () => Promise<PersonActor>,
  show: ShowPicture,
  followUp: string,
): SessionToolDefinition {
  return {
    name: SITE_MOCKUP_TOOL,
    description: `Show the person a realistic before and after screen: one complete HTML document, in the product’s look, marked data-mockup="before" and data-mockup="after". ${followUp}`,
    inputSchema: mockupProposalSchema.shape,
    handler: async (raw) => {
      const caller = await writer();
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
      try {
        const fileId = await show(
          caller,
          {
            filename: `${title}.html`,
            contentType: 'text/html',
            content: Buffer.from(parsed.data.html, 'utf8'),
          },
          SITE_MOCKUP_EVENT,
          { title },
        );
        return { shown: true, fileId };
      } catch (error) {
        if (error instanceof AttachmentRefusedError)
          throw new ToolErrorForModel('INVALID', error.message);
        throw error;
      }
    },
  };
}
