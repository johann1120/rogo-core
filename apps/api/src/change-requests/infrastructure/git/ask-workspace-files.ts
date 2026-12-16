/* eslint-disable security/detect-non-literal-fs-filename -- Every path is normalized and symlink checked beneath a server-owned disposable worktree. */
import { constants } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';

export async function writeAskWorkspaceFile(
  root: string,
  relative: string,
  content: string,
): Promise<void> {
  const normalized = normalizeRepoPath(relative);
  if (
    normalized === null ||
    normalized === '' ||
    normalized !== relative ||
    normalized.split('/').some((part) => part === '.git' || part === 'node_modules')
  )
    throw new Error(
      'An edit must name a normalized repository file outside .git and node_modules.',
    );
  const canonical = await realpath(root);
  const target = path.resolve(canonical, normalized);
  if (!isInsideRoot(canonical, target, { rootCounts: false }))
    throw new Error('Edit is outside its worktree.');
  await ensureAskWorkspaceDirectory(canonical, path.posix.dirname(normalized));
  await writeFile(target, content, {
    flag: constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | constants.O_NOFOLLOW,
    mode: 0o600,
  });
}

export async function ensureAskWorkspaceDirectory(root: string, relative: string): Promise<void> {
  const normalized = normalizeRepoPath(relative);
  if (normalized === null) throw new Error('A workspace directory must be repository-relative.');
  let parent = await realpath(root);
  for (const segment of normalized.split('/').filter(Boolean)) {
    parent = path.join(parent, segment);
    await mkdir(parent, { recursive: false }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const entry = await lstat(parent);
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw new Error('A workspace directory cannot follow a symlink.');
  }
}

/** A workspace file's text for an exact edit (7.1), under the same path rules; null when absent. */
export async function readAskWorkspaceFile(root: string, relative: string): Promise<string | null> {
  const normalized = normalizeRepoPath(relative);
  if (
    normalized === null ||
    normalized === '' ||
    normalized !== relative ||
    normalized.split('/').some((part) => part === '.git' || part === 'node_modules')
  )
    throw new Error(
      'An edit must name a normalized repository file outside .git and node_modules.',
    );
  const canonical = await realpath(root);
  const target = path.resolve(canonical, normalized);
  if (!isInsideRoot(canonical, target, { rootCounts: false }))
    throw new Error('Edit is outside its worktree.');
  return await readFile(target, {
    encoding: 'utf8',
    flag: constants.O_RDONLY | constants.O_NOFOLLOW,
  }).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    throw error;
  });
}
