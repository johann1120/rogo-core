// Each target chat's working folder on disk (_plans/target-chat-and-attachments.md, 3.4, 3.6):
// `$DATA_DIR/target-chat/<id>/`, the hosted session's cwd, holding the files a person attached.
// Only a server-minted uuid and a name made plain reach a path.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ChatFolders } from '../../../../core/target-chat/ports/ChatFolders.port.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

export class FsChatFolders implements ChatFolders {
  constructor(private readonly root: string) {}

  private folderOf(id: string): string {
    if (!UUID.test(id)) throw new Error(`not a conversation id: ${id}`);
    return path.join(this.root, id);
  }

  async prepare(conversationId: string): Promise<string> {
    const folder = this.folderOf(conversationId);
    await mkdir(folder, { recursive: true });
    return folder;
  }

  async write(conversationId: string, name: string, content: Buffer): Promise<string> {
    if (!FILE_NAME.test(name)) throw new Error(`"${name}" is not a plain file name`);
    const folder = await this.prepare(conversationId);
    await writeFile(path.join(folder, name), content);
    return name;
  }

  async remove(conversationId: string): Promise<void> {
    await rm(this.folderOf(conversationId), { recursive: true, force: true });
  }

  async list(): Promise<string[]> {
    try {
      const names = await readdir(this.root);
      return names.filter((name) => UUID.test(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
