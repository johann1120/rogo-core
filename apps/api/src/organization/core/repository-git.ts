// A repository's git settings, read and changed in one place: the branch its change requests land
// on (the `defaultBranch` column, copied to each new CR as `targetBranch`), who Rogo's commits there
// are by, and the folder its CR branches are cut under (`settings.git`, read by
// `readRepoGitSettings` — the git adapter and the CR branch's minting read nothing else).
//
// Reading falls back (Rogo Bot, `feature`); a change refuses what git could not carry, naming each
// field, so a person never saves a setting that silently does nothing.

import type { RepositoryGit, RepositoryGitBody } from '@rogo/api-schemas';

import { getLogger } from '../../logger.js';
import { DomainError } from '../../shared/core/domain/errors.js';
import {
  identityOf,
  readRepoGitSettings,
  validRefPath,
} from '../../shared/core/domain/repo-git-settings.js';
import type { Repository } from '../../shared/core/domain/types.js';
import { getRepositoryService } from './ports/RepositoryService.port.js';

export function repositoryGitOf(repo: Repository): RepositoryGit {
  const git = readRepoGitSettings(repo.settings);
  return {
    repositoryId: repo.id,
    targetBranch: repo.defaultBranch,
    authorName: git.author?.name ?? null,
    authorEmail: git.author?.email ?? null,
    crBranchPrefix: git.crBranchPrefix,
    allowDirectMerge: repo.allowDirectMerge !== false,
  };
}

export type RepositoryGitRefusals = Partial<Record<keyof RepositoryGitBody, string>>;

export type RepositoryGitChange =
  | {
      readonly ok: true;
      readonly defaultBranch: string;
      readonly settings: Record<string, unknown>;
      readonly allowDirectMerge?: boolean;
    }
  | { readonly ok: false; readonly refusals: RepositoryGitRefusals };

const blank = (v: string | null): string | null =>
  v === null || v.trim() === '' ? null : v.trim();

// The repository's new `defaultBranch` and `settings` — `settings.git` replaced, every other key
// kept as it was — or why not.
export function changeRepositoryGit(
  repo: Repository,
  body: RepositoryGitBody,
): RepositoryGitChange {
  const refusals: RepositoryGitRefusals = {};
  const targetBranch = body.targetBranch.trim();
  const crBranchPrefix = body.crBranchPrefix.trim();
  const name = blank(body.authorName);
  const email = blank(body.authorEmail);
  if (!validRefPath(targetBranch, 255)) refusals.targetBranch = 'Not a branch name git accepts.';
  if (!validRefPath(crBranchPrefix)) {
    refusals.crBranchPrefix = 'Not a branch folder git accepts (letters, digits, . _ - and /).';
  }
  if ((name === null) !== (email === null)) {
    refusals[name === null ? 'authorName' : 'authorEmail'] =
      'Give both a name and an email, or neither (Rogo Bot).';
  } else if (name !== null && identityOf(name, email) === null) {
    refusals.authorEmail = 'Not a name and email git can carry (no < >, one @).';
  }
  if (Object.keys(refusals).length > 0) return { ok: false, refusals };
  const git: Record<string, unknown> = { crBranchPrefix };
  if (name !== null && email !== null) Object.assign(git, { authorName: name, authorEmail: email });
  return {
    ok: true,
    defaultBranch: targetBranch,
    settings: { ...repo.settings, git },
    ...(body.allowDirectMerge !== undefined && { allowDirectMerge: body.allowDirectMerge }),
  };
}

export class RepositoryGitNotFound extends DomainError {}
export class RepositoryGitRefused extends DomainError {
  constructor(readonly refusals: RepositoryGitRefusals) {
    super('The git settings were refused.');
  }
}

// The one read and the one change both the page and the tools make.
export async function readRepositoryGit(repositoryId: string): Promise<RepositoryGit> {
  const repo = await getRepositoryService().findById(repositoryId);
  if (!repo) throw new RepositoryGitNotFound(`Repository ${repositoryId} not found`);
  return repositoryGitOf(repo);
}

export async function setRepositoryGit(
  repositoryId: string,
  body: RepositoryGitBody,
): Promise<RepositoryGit> {
  const repo = await getRepositoryService().findById(repositoryId);
  if (!repo) throw new RepositoryGitNotFound(`Repository ${repositoryId} not found`);
  const change = changeRepositoryGit(repo, body);
  if (!change.ok) throw new RepositoryGitRefused(change.refusals);
  const updated = await getRepositoryService().update(repositoryId, {
    defaultBranch: change.defaultBranch,
    settings: change.settings,
    ...(change.allowDirectMerge !== undefined && { allowDirectMerge: change.allowDirectMerge }),
  });
  const view = repositoryGitOf(updated);
  getLogger().info({ repositoryId, git: view }, 'repository.git_settings_changed');
  return view;
}
