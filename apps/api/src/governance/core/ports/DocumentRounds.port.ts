import type { DocumentProfile } from '../document-driven-governance/profile.js';

export interface DocumentRound {
  changeRequestId: string;
  activityRecordId: string;
}

// A round's first delivery owns its documents, including after a hosted-session resume.
export interface IDocumentRounds {
  resolve(
    round: DocumentRound,
    fresh: () => Promise<DocumentProfile | null>,
  ): Promise<DocumentProfile | null>;
}

let implementation: IDocumentRounds | undefined;
export function registerDocumentRounds(value: IDocumentRounds): void {
  implementation = value;
}
export function findDocumentRounds(): IDocumentRounds | undefined {
  return implementation;
}
export function resetDocumentRounds(): void {
  implementation = undefined;
}
