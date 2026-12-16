// Repository service inputs — `cr-page`.

export interface CreateRepositoryInput {
  projectId: string;
  name: string;
  description?: string | null;
  repoUrl: string;
  defaultBranch?: string;
  clonePath?: string | null;
  settings?: Record<string, unknown>;
  allowDirectMerge?: boolean;
  isActive?: boolean;
}
export interface UpdateRepositoryInput {
  name?: string;
  description?: string | null;
  repoUrl?: string;
  defaultBranch?: string;
  clonePath?: string | null;
  settings?: Record<string, unknown>;
  allowDirectMerge?: boolean;
  isActive?: boolean;
}
