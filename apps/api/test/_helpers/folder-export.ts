// The exporter (one-cr-store 9.1) over a spec's own fakes: the outbox of a `FakeCrStore` on the
// spec's in-memory store, its documents, its workspace and its git — what a `CrDocumentRetention`
// built by a spec writes through (`folder`).

import type { IProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import type { IWorkspace } from '../../src/change-requests/core/ports/Workspace.port.js';
import { CrFolderExport } from '../../src/change-requests/infrastructure/git/cr-folder-export.js';
import { FakeCrStore } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import type { IGitService } from '../../src/shared/core/ports/GitService.port.js';

export function folderExportOver(deps: {
  readonly memory: InMemoryStore;
  readonly documents: IProducedDocumentRepository;
  readonly workspace: IWorkspace;
  readonly git: Pick<IGitService, 'writeFile'>;
}): () => CrFolderExport {
  const exporter = new CrFolderExport({
    store: () => new FakeCrStore(deps.memory),
    documents: () => deps.documents,
    workspace: () => deps.workspace,
    git: () => deps.git,
  });
  return () => exporter;
}
