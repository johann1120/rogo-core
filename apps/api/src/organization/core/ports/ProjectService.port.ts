import type {
  CreateProjectInput,
  UpdateProjectInput,
} from '../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  ListOpts,
  Page,
  Project,
  Repository,
} from '../../../shared/core/domain/types.js';

export interface IProjectService {
  list(opts?: ListOpts): Promise<Page<Project>>;
  findById(id: string): Promise<Project | null>;
  listChildren(id: string, opts?: ListOpts): Promise<Page<Repository>>;
  create(input: CreateProjectInput): Promise<Project>;
  update(id: string, patch: UpdateProjectInput): Promise<Project>;
  delete(id: string): Promise<void>;
  previewDelete(id: string): Promise<CascadeCounts>;
}

let _impl: IProjectService | undefined;

export function registerProjectService(impl: IProjectService): void {
  _impl = impl;
}

export function getProjectService(): IProjectService {
  if (!_impl) {
    throw new Error('IProjectService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetProjectService(): void {
  _impl = undefined;
}
