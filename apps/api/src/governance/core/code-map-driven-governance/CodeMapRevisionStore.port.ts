// The identity of the compiled map published by governance, not a persisted copy of its tree.
// Admission can lock this small reference while checking an evidence manifest.
export interface CodeMapRevision {
  readonly repositoryId: string;
  readonly version: string;
  readonly updatedAt: Date;
}

export interface ICodeMapRevisionStore {
  // With a transaction, lock the existing row against a competing publication until it ends.
  current(repositoryId: string, transaction?: unknown): Promise<CodeMapRevision | null>;
  // Compare-and-set; publishing the already-current version is an idempotent success.
  publish(
    repositoryId: string,
    version: string,
    expectedVersion: string | null,
    transaction?: unknown,
  ): Promise<boolean>;
  remove(repositoryId: string): Promise<void>;
}

export class StaleCodeMapRevisionError extends Error {
  readonly code = 'stale_code_map_revision';

  constructor(readonly repositoryId: string) {
    super(`Code map revision changed during compilation for repository ${repositoryId}`);
    this.name = 'StaleCodeMapRevisionError';
  }
}
