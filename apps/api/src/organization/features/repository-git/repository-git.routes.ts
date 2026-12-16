// A repository's git settings, mounted at `/api/repositories` beside the frozen org CRUD (which
// takes no new work, `arch.structure` item 1):
//
// - `GET /:id/git`: the branch its change requests land on, who Rogo's commits there are by, the
//   folder its CR branches are cut under
// - `PUT /:id/git`: change them; `settings.git` is replaced and every other setting kept
//
// The `repo_git_read` / `repo_git_set` tools make the same read and change (`core/repository-git`).
// A person's only: none declares `allowsSystems()`, so the default deny refuses a system here.
// A change applies to change requests created after it; one already cut keeps its branch. A new
// target branch refreshes the repository's code map at once (`saveRepositoryGit`).

import {
  idParamSchema,
  type RepositoryGit,
  type RepositoryGitBody,
  repositoryGitBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';

import { refreshAreasForTargetBranch } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  RepositoryGitNotFound,
  RepositoryGitRefused,
  readRepositoryGit,
  setRepositoryGit,
} from '../../core/repository-git.js';

export const repositoryGitRouter: ExpressRouter = Router();

// The api's refusal for a git-settings error; anything else as it came.
export function repositoryGitHttpError(error: unknown): unknown {
  if (error instanceof RepositoryGitNotFound) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  }
  if (error instanceof RepositoryGitRefused) {
    return new HttpError(
      422,
      'VALIDATION_FAILED',
      error.message,
      { fields: error.refusals },
      { cause: error },
    );
  }
  return error;
}

// The one change the page and `repo_git_set` make: save, then — when the target branch moved —
// refresh the repository's code map at once (`refreshAreasForTargetBranch`), so a check made right
// after reads the new branch, or says at once that it cannot be read.
export async function saveRepositoryGit(
  repositoryId: string,
  body: RepositoryGitBody,
): Promise<RepositoryGit> {
  const before = await readRepositoryGit(repositoryId);
  const after = await setRepositoryGit(repositoryId, body);
  if (after.targetBranch !== before.targetBranch) await refreshAreasForTargetBranch(repositoryId);
  return after;
}

repositoryGitRouter.get('/:id/git', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  try {
    res.json({ data: await readRepositoryGit(id) });
  } catch (error) {
    throw repositoryGitHttpError(error);
  }
});

repositoryGitRouter.put(
  '/:id/git',
  validate({ params: idParamSchema, body: repositoryGitBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    try {
      res.json({ data: await saveRepositoryGit(id, req.body as RepositoryGitBody) });
    } catch (error) {
      throw repositoryGitHttpError(error);
    }
  },
);
