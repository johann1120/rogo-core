// Each conversation's working folder (_plans/target-chat-and-attachments.md, 3.4, 3.6): the hosted
// session's cwd, holding the files a person attached, copied in as `<id8>-<safe name>`. Removed
// when the conversation closes; the sweep removes any no open conversation holds.

export interface ChatFolders {
  // The folder, made when it is not there; its absolute path.
  prepare(conversationId: string): Promise<string>;
  // Writes a file into the folder; its name there.
  write(conversationId: string, name: string, content: Buffer): Promise<string>;
  remove(conversationId: string): Promise<void>;
  // Every conversation id that has a folder.
  list(): Promise<string[]>;
}
