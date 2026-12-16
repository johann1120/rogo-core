// In-memory IDocumentCatalog. Tests seed compiled documents per worktree
// path with `set()`; selector and delivery specs then exercise routing
// without a checked-out repo. No compilation is reimplemented here — a test
// that wants real parsing calls `compileDocumentIndex` on a fixture and
// hands the result over.

import type { CompiledDocument, DocumentIndex } from '@rogo/api-schemas';

import type { IDocumentCatalog } from '../../../../governance/core/ports/DocumentCatalog.port.js';

export class FakeDocumentCatalog implements IDocumentCatalog {
  private readonly byWorktree = new Map<string, DocumentIndex>();

  set(worktreePath: string, documents: CompiledDocument[], warnings: string[] = []): void {
    this.byWorktree.set(worktreePath, { documents, warnings });
  }

  clear(): void {
    this.byWorktree.clear();
  }

  compile(worktreePath: string): Promise<DocumentIndex> {
    return Promise.resolve(this.byWorktree.get(worktreePath) ?? { documents: [], warnings: [] });
  }
}
