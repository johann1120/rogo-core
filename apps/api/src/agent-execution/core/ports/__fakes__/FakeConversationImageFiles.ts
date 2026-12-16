import {
  CONVERSATION_IMAGE_MAX_BYTES,
  type ConversationImageFiles,
} from '../ConversationImageFiles.port.js';

export class FakeConversationImageFiles implements ConversationImageFiles {
  private readonly files = new Map<string, Buffer>();

  put(conversationId: string, path: string, content: Buffer): void {
    this.files.set(JSON.stringify([conversationId, path]), content);
  }

  read(conversationId: string, path: string): Promise<Buffer | null> {
    const held = this.files.get(JSON.stringify([conversationId, path]));
    if (held === undefined || held.byteLength > CONVERSATION_IMAGE_MAX_BYTES)
      return Promise.resolve(null);
    return Promise.resolve(Buffer.from(held));
  }
}
