import type {
  CreateRepositoryInput,
  UpdateRepositoryInput,
} from '../../../change-requests/core/domain/inputs.js';
import type { ListOpts, Page, Repository } from '../../../shared/core/domain/types.js';

// Repository has no cascading org descendants — no previewDelete in MVP.
// ChangeRequest deletion is owned by a separate flow (Phase 5+).
export interface IRepositoryService {
  list(opts?: ListOpts): Promise<Page<Repository>>;
  findById(id: string): Promise<Repository | null>;
  // The repository registered for a GitHub `owner/name` — how a webhook
  // delivery names it. Matches `repoUrl` with or without `.git`, case
  // insensitive (GitHub full names are). null when Rogo has no such repo.
  findByGithubFullName(fullName: string): Promise<Repository | null>;
  create(input: CreateRepositoryInput): Promise<Repository>;
  update(id: string, patch: UpdateRepositoryInput): Promise<Repository>;
  delete(id: string): Promise<void>;
}

let _impl: IRepositoryService | undefined;

export function registerRepositoryService(impl: IRepositoryService): void {
  _impl = impl;
}

export function getRepositoryService(): IRepositoryService {
  if (!_impl) {
    throw new Error('IRepositoryService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRepositoryService(): void {
  _impl = undefined;
}
