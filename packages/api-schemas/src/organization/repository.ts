import { z } from 'zod';

export const repositorySchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  repoUrl: z.string(),
  defaultBranch: z.string(),
  clonePath: z.string().nullable(),
  settings: z.record(z.string(), z.unknown()),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Repository = z.infer<typeof repositorySchema>;

export const createRepositoryBodySchema = z.object({
  projectId: z.uuid(),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).nullish(),
  repoUrl: z.string().min(1).max(2048),
  defaultBranch: z.string().min(1).max(255).optional(),
  clonePath: z.string().max(2048).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type CreateRepositoryBody = z.infer<typeof createRepositoryBodySchema>;

export const updateRepositoryBodySchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).nullish(),
  repoUrl: z.string().min(1).max(2048).optional(),
  defaultBranch: z.string().min(1).max(255).optional(),
  clonePath: z.string().max(2048).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateRepositoryBody = z.infer<typeof updateRepositoryBodySchema>;

// A repository's git settings (`GET` / `PUT /api/repositories/:id/git`): the branch a change
// request lands on (the repository's `defaultBranch`), who Rogo's commits there are by (author and
// committer; both null: Rogo Bot), and the folder a CR branch is cut under (`<prefix>/cr-<n>-…`).
export const repositoryGitSchema = z.object({
  repositoryId: z.uuid(),
  targetBranch: z.string(),
  authorName: z.string().nullable(),
  authorEmail: z.string().nullable(),
  crBranchPrefix: z.string(),
  allowDirectMerge: z.boolean(),
});
export type RepositoryGit = z.infer<typeof repositoryGitSchema>;

export const repositoryGitBodySchema = z.object({
  targetBranch: z.string().trim().min(1).max(255),
  // Both or neither; empty is none.
  authorName: z.string().trim().max(255).nullable(),
  authorEmail: z.string().trim().max(255).nullable(),
  crBranchPrefix: z.string().trim().min(1).max(100),
  allowDirectMerge: z.boolean().optional(),
});
export type RepositoryGitBody = z.infer<typeof repositoryGitBodySchema>;
