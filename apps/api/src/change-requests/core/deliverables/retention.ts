import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { decisionIdOf } from '../../../governance/core/design-decision-driven-governance/render.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type {
  CrDocumentRetain,
  CrDocumentWrite,
  ICrDocumentRetention,
} from '../ports/CrDocumentRetention.port.js';
import { getCrFolderExport, type ICrFolderExport } from '../ports/CrFolderExport.port.js';
import { getCrStore, type ICrDecisions } from '../ports/CrStore.port.js';
import type { IProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { crDocsDirRel, REQUEST_FILES_DIR } from './layout.js';
import { serialisedByWorktree } from './produce.js';

export class CrDocumentRetention implements ICrDocumentRetention {
  constructor(
    private readonly deps: {
      git: IGitService;
      documents: IProducedDocumentRepository;
      changeRequests: Pick<IChangeRequestService, 'findById'>;
      // Where a written document goes out to the worktree (one-cr-store 9.1).
      folder?: () => Pick<ICrFolderExport, 'written'>;
      // Where a decision file a change request writes is kept (one-cr-store 9.6).
      decisions?: () => Pick<ICrDecisions, 'written'>;
    },
  ) {}

  write(input: CrDocumentWrite): Promise<void> {
    return serialisedByWorktree(input.worktreePath, () => this.writeSerialised(input));
  }

  // The store first, then the export: the worktree's file is the revision just stored, written
  // from the store (one-cr-store 9.3).
  private async writeSerialised(input: CrDocumentWrite): Promise<void> {
    const revisionId = await this.retain(input);
    await (this.deps.folder ?? getCrFolderExport)().written({
      changeRequestId: input.changeRequestId,
      worktreePath: input.worktreePath,
      revisionId,
    });
  }

  async retain(input: CrDocumentRetain): Promise<string> {
    assertRelativePath(input.path);
    // Allocate once per durable-only write; a supplied operation identity survives retries.
    const intent = input.writeIntentId ?? (input.activityRecordId === null ? randomUUID() : null);
    const revision = await this.deps.documents.save(
      input.changeRequestId,
      input.activityRecordId,
      input.path,
      input.content,
      intent,
    );
    // A decision file is repository precedent too (one-cr-store 9.6): the store keeps it as this
    // change request's revision, on its branch until the repository holds it.
    const decisionId = decisionIdOf(input.path);
    if (decisionId !== null) {
      await (this.deps.decisions ?? (() => getCrStore().decisions))().written(
        input.changeRequestId,
        { decisionId, content: input.content },
      );
    }
    return revision;
  }

  // Includes uncommitted rendered output and accepted external deliveries. A failed read or
  // store write prevents cleanup; it cannot silently turn a closed CR's documents into holes.
  async capture(changeRequestId: string): Promise<void> {
    const cr = await this.deps.changeRequests.findById(changeRequestId);
    if (cr === null) throw new Error(`Cannot retain documents of unknown CR ${changeRequestId}`);
    if (!(await this.deps.git.worktreeExists(cr.repositoryId, cr.id))) return;
    const worktree = await this.deps.git.resolveWorktreePath(cr.repositoryId, cr.id);
    const prefix = `${crDocsDirRel(cr.crNumber, cr.slug)}/`;
    for (const path of await this.deps.git.listWorktreeFiles(worktree, prefix)) {
      if (path.startsWith(`${prefix}${REQUEST_FILES_DIR}/`)) continue;
      assertRelativePath(path);
      if (!path.startsWith(prefix)) throw new Error('CR document path is outside its folder');
      const content = await this.deps.git.readFile(cr.repositoryId, cr.id, path);
      if (content === null) throw new Error(`Cannot retain CR document ${path}`);
      const kept = await this.deps.documents.latest(cr.id, path);
      if (kept?.content === content) continue;
      const history = await this.deps.documents.history(cr.id, path);
      const previous = history.at(-1);
      // Capturing the same observed transition is idempotent, while a later A → B → A is new.
      const intent = sha256(JSON.stringify(['capture', previous?.id ?? null, content]));
      await this.deps.documents.save(cr.id, null, path, content, intent);
    }
  }
}

// A stored document path must already BE a repo path (`normalizeRepoPath` gives it back
// unchanged), and not the root and holding no NUL.
function assertRelativePath(path: string): void {
  if (path === '' || path.includes('\0') || normalizeRepoPath(path) !== path) {
    throw new Error('CR document path must be a contained repository-relative path');
  }
}

import { randomUUID } from 'node:crypto';
