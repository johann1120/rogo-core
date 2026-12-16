// Disk IDocumentCatalog: the thin adapter over the core compiler. All the
// logic lives in `core/governance/document-driven-governance/compile.ts` so the fake and the disk
// implementation can never disagree about what a catalog contains.

import type { DocumentIndex } from '@rogo/api-schemas';
import { compileDocumentIndex } from '../../../core/document-driven-governance/compile.js';
import type { IDocumentCatalog } from '../../../core/ports/DocumentCatalog.port.js';

export class DiskDocumentCatalog implements IDocumentCatalog {
  compile(worktreePath: string): Promise<DocumentIndex> {
    return compileDocumentIndex(worktreePath);
  }
}
