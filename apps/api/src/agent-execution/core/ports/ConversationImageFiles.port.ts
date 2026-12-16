export const CONVERSATION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface ConversationImageFiles {
  read(conversationId: string, path: string): Promise<Buffer | null>;
}

let implementation: ConversationImageFiles | undefined;

export function registerConversationImageFiles(files: ConversationImageFiles): void {
  implementation = files;
}

export function findConversationImageFiles(): ConversationImageFiles | undefined {
  return implementation;
}

export function resetConversationImageFiles(): void {
  implementation = undefined;
}
