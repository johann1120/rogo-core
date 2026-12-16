// Every CR document goes into the store before anything reads it; its worktree file is the export.
export interface CrDocumentWrite {
  changeRequestId: string;
  activityRecordId: string | null;
  worktreePath: string;
  path: string;
  content: string;
  writeIntentId?: string;
}

export type CrDocumentRetain = Omit<CrDocumentWrite, 'worktreePath'>;

export interface ICrDocumentRetention {
  // The bytes into the store (an immutable revision and its export entry) without touching the
  // worktree; the revision's id.
  retain(input: CrDocumentRetain): Promise<string>;
  // The store first, then the export (one-cr-store 9.1): the revision written into the worktree.
  write(input: CrDocumentWrite): Promise<void>;
  capture(changeRequestId: string): Promise<void>;
}

let implementation: ICrDocumentRetention | undefined;
export function registerCrDocumentRetention(value: ICrDocumentRetention): void {
  implementation = value;
}
export function getCrDocumentRetention(): ICrDocumentRetention {
  if (implementation === undefined) throw new Error('ICrDocumentRetention not wired');
  return implementation;
}
export function resetCrDocumentRetention(): void {
  implementation = undefined;
}
