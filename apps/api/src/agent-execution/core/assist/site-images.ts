import { wireframeViewSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import { person } from '../../../shared/core/domain/actor.js';
import {
  AttachmentRefusedError,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import { findConversationImageFiles } from '../ports/ConversationImageFiles.port.js';
import { type ConversationView, getConversations } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { SITE_COMPARISON_EVENT, SITE_IMAGE_EVENT } from './site-filter.js';

export const SITE_IMAGE_TOOL = 'site_show_image';
export const SITE_IMAGE_OWNER = 'site_conversation';

const TYPES = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
]);

const input = z.object({
  path: z
    .string()
    .min(1)
    .max(1000)
    .describe('The image file, as a path inside the code you can read.'),
  label: z.string().trim().min(1).max(200).describe('What the image shows, in plain words.'),
});

function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot).toLowerCase();
}

const notFound = () => new ToolErrorForModel('NOT_FOUND', 'No image there.');

export function comparisonTool(
  conversation: ConversationView,
  callerOf: () => string | null,
): SessionToolDefinition {
  return {
    name: 'site_show_comparison',
    description:
      'Draw a before and after view of one screen. Use actual labels, short product language and the changed controls. Mark additions, moves and removals. Never include code or file paths.',
    inputSchema: wireframeViewSchema.omit({ kind: true }).shape,
    handler: async (raw) => {
      if (!conversation.openedBy || callerOf() !== conversation.openedBy) throw notFound();
      const view = wireframeViewSchema.safeParse({ ...raw, kind: 'wireframe' });
      if (!view.success)
        throw new ToolErrorForModel('INVALID', 'Provide a bounded before and after view.');
      await getConversations().emitPurposeEvent(
        conversation.sessionKey,
        SITE_COMPARISON_EVENT,
        view.data,
      );
      return { shown: true };
    },
  };
}

export function siteImageTool(
  conversation: ConversationView,
  callerOf: () => string | null,
): SessionToolDefinition | null {
  const { customerId, openedBy } = conversation;
  if (customerId === null || openedBy === null) return null;
  return {
    name: SITE_IMAGE_TOOL,
    description:
      'Show the person an image from the code you can read (PNG, JPEG, GIF or WebP, at most 5 MB). They see the image and your label, never the path.',
    inputSchema: input.shape,
    handler: async (raw) => {
      const sub = callerOf();
      const parsed = input.safeParse(raw);
      if (sub !== openedBy || !parsed.success) throw notFound();
      const extension = extensionOf(parsed.data.path);
      const contentType = TYPES.get(extension);
      const content =
        contentType === undefined
          ? null
          : await findConversationImageFiles()?.read(conversation.id, parsed.data.path);
      if (contentType === undefined || content === undefined || content === null) throw notFound();
      try {
        const attachments = getAttachments();
        const file = await attachments.upload(person(sub), {
          customerId,
          filename: `image${extension}`,
          contentType,
          content,
        });
        await attachments.link(customerId, { kind: SITE_IMAGE_OWNER, id: conversation.id }, [
          file.id,
        ]);
        await getConversations().emitPurposeEvent(conversation.sessionKey, SITE_IMAGE_EVENT, {
          fileId: file.id,
          label: parsed.data.label,
        });
        return { shown: true };
      } catch (error) {
        if (error instanceof AttachmentRefusedError) throw notFound();
        getLogger().warn(
          { conversationId: conversation.id, err: error },
          'conversation.site_image_failed',
        );
        throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
      }
    },
  };
}
