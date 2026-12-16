export interface RecordedAuthor {
  id: string;
  name: string;
  me: boolean;
}

export interface RecordedAuthors {
  resolve(
    recorded: readonly (string | null)[],
    me: string | null,
  ): Promise<(recorded: string | null) => RecordedAuthor>;
}

let impl: RecordedAuthors | undefined;

export function registerRecordedAuthors(port: RecordedAuthors): void {
  impl = port;
}

export function getRecordedAuthors(): RecordedAuthors {
  if (!impl) throw new Error('RecordedAuthors not wired');
  return impl;
}

export function resetRecordedAuthors(): void {
  impl = undefined;
}
