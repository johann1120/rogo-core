// The `_rogo` document catalog, read side (doc-catalog Phase 1).
//
// A port rather than a direct read because the catalog lives in the target
// repo's worktree: production compiles it off disk per run, tests hand over
// an in-memory index, and the selector/profile code stays pure and
// fake-testable either way (conventions D).

import type { DocumentIndex } from '@rogo/api-schemas';

export interface IDocumentCatalog {
  // The compiled catalog for this worktree's bytes. Compiled per call, never
  // cached at boot — the worktree is the CR's branch.
  compile(worktreePath: string): Promise<DocumentIndex>;
}

let _impl: IDocumentCatalog | undefined;

export function registerDocumentCatalog(impl: IDocumentCatalog): void {
  _impl = impl;
}

export function getDocumentCatalog(): IDocumentCatalog {
  if (!_impl) {
    throw new Error('IDocumentCatalog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetDocumentCatalog(): void {
  _impl = undefined;
}
