// Conversation folders in memory: the names written into each.

import type { ChatFolders } from '../ChatFolders.port.js';

export class FakeChatFolders implements ChatFolders {
  readonly folders = new Map<string, Map<string, Buffer>>();

  prepare(conversationId: string): Promise<string> {
    if (!this.folders.has(conversationId)) this.folders.set(conversationId, new Map());
    return Promise.resolve(`/data/target-chat/${conversationId}`);
  }

  write(conversationId: string, name: string, content: Buffer): Promise<string> {
    const folder = this.folders.get(conversationId) ?? new Map<string, Buffer>();
    folder.set(name, Buffer.from(content));
    this.folders.set(conversationId, folder);
    return Promise.resolve(name);
  }

  remove(conversationId: string): Promise<void> {
    this.folders.delete(conversationId);
    return Promise.resolve();
  }

  list(): Promise<string[]> {
    return Promise.resolve([...this.folders.keys()]);
  }
}
