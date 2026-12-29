export interface ArchiveFile {
  path: string;
  content: Buffer;
}

export interface ArchiveReader {
  unpack(content: Buffer): Promise<ArchiveFile[]>;
}

let implementation: ArchiveReader | undefined;

export function registerArchiveReader(reader: ArchiveReader): void {
  implementation = reader;
}

export function getArchiveReader(): ArchiveReader {
  if (implementation === undefined) throw new Error('ArchiveReader not wired');
  return implementation;
}

export function resetArchiveReader(): void {
  implementation = undefined;
}
