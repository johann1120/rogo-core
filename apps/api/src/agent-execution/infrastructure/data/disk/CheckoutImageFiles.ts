import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { absentOn } from '../../../../shared/core/domain/absent-on.js';
import {
  CONVERSATION_IMAGE_MAX_BYTES,
  type ConversationImageFiles,
} from '../../../core/ports/ConversationImageFiles.port.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolved(target: string): Promise<string | null> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path confined to the conversation's own checkout.
    return await realpath(target);
  } catch (error) {
    absentOn(error, ['ENOENT', 'ENOTDIR']);
    return null;
  }
}

export class CheckoutImageFiles implements ConversationImageFiles {
  constructor(private readonly baseDir: string) {}

  async read(conversationId: string, asked: string): Promise<Buffer | null> {
    if (!ID.test(conversationId) || asked === '' || asked.includes('\0')) return null;
    const root = await resolved(path.join(path.resolve(this.baseDir), conversationId));
    if (root === null) return null;
    const file = await resolved(path.resolve(root, asked));
    if (!file?.startsWith(root + path.sep)) return null;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path confined to the conversation's own checkout.
    const found = await stat(file);
    if (!found.isFile() || found.size === 0 || found.size > CONVERSATION_IMAGE_MAX_BYTES)
      return null;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path confined to the conversation's own checkout.
    return readFile(file);
  }
}
