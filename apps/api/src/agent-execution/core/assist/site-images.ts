import { wireframeViewSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { AttachmentRefusedError } from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { ConversationImageFiles } from '../ports/ConversationImageFiles.port.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { SITE_COMPARISON_EVENT, SITE_IMAGE_EVENT } from './picture-events.js';
import type { ShowPicture } from './picture-upload.js';

export const SITE_COMPARISON_TOOL = 'site_show_comparison';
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
  writer: () => Promise<PersonActor>,
  emit: (sessionKey: string, name: string, payload: unknown) => Promise<void>,
): SessionToolDefinition {
  return {
    name: SITE_COMPARISON_TOOL,
    description:
      'Draw a before and after view of one screen. Use actual labels, short product language and the changed controls. Mark additions, moves and removals. Never include code or file paths.',
    inputSchema: wireframeViewSchema.omit({ kind: true }).shape,
    handler: async (raw) => {
      await writer();
      const view = wireframeViewSchema.safeParse({ ...raw, kind: 'wireframe' });
      if (!view.success)
        throw new ToolErrorForModel('INVALID', 'Provide a bounded before and after view.');
      await emit(conversation.sessionKey, SITE_COMPARISON_EVENT, view.data);
      return { shown: true };
    },
  };
}

export function siteImageTool(
  conversation: ConversationView,
  writer: () => Promise<PersonActor>,
  show: ShowPicture,
  images: () => ConversationImageFiles | undefined,
): SessionToolDefinition {
  return {
    name: SITE_IMAGE_TOOL,
    description:
      'Show the person an image from the code you can read (PNG, JPEG, GIF or WebP, at most 5 MB). They see the image and your label, never the path.',
    inputSchema: input.shape,
    handler: async (raw) => {
      const caller = await writer();
      const parsed = input.safeParse(raw);
      if (!parsed.success) throw notFound();
      const extension = extensionOf(parsed.data.path);
      const contentType = TYPES.get(extension);
      const content =
        contentType === undefined ? null : await images()?.read(conversation.id, parsed.data.path);
      if (contentType === undefined || content === undefined || content === null) throw notFound();
      try {
        await show(
          caller,
          { filename: `image${extension}`, contentType, content },
          SITE_IMAGE_EVENT,
          { label: parsed.data.label },
        );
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
