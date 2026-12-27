import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';

// What a repository-relative path is in the worktree: a file or a folder, links resolved and kept
// inside it; null when it is not there or leads out.
export async function pathKindIn(
  worktreePath: string,
  rel: string,
): Promise<'file' | 'dir' | null> {
  const target = path.resolve(worktreePath, rel);
  if (!isInsideRoot(worktreePath, target, { rootCounts: false })) return null;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the server-issued worktree and a path checked inside it
    const [root, real] = await Promise.all([realpath(worktreePath), realpath(target)]);
    if (!isInsideRoot(root, real, { rootCounts: false })) return null;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolved inside the worktree
    const stat = await lstat(real);
    if (stat.isFile()) return 'file';
    return stat.isDirectory() ? 'dir' : null;
  } catch {
    // silent-catch-ok: a path that is not there is no file of the worktree
    return null;
  }
}
