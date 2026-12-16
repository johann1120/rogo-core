// Which files in a repository are Rogo's own records
// (_plans/one-citation-reader-and-shared-helpers.md, 7.4): the one answer the api and the web
// share. The commit's `pipeline` flag and `/changes`, the gate history's "Now" block, the code map's
// unclaimed report, the revise scope rule's tree diff and the web's file lists all ask it here.
// Zod-free (eslint.config.js).

import { normalizeRepoPath } from './paths.js';

// Rogo's folder, at the repository root and in any folder (a folder's `_rogo/policy.yaml`).
const ROGO_DIR = '_rogo';
// `_rogo/`'s name before the rename, at the root only: CR branches from before it still carry it.
const LEGACY_ROOT = '_adf';

/**
 * Whether `path` is one of Rogo's own records — never code:
 *
 * - a `_rogo` folder at any depth, and everything under it: the root's change-request folders,
 *   decisions, control documents and the code map's central list and policy, and every folder's
 *   own `_rogo/policy.yaml`;
 * - the root `_adf` folder and everything under it.
 *
 * The path goes through `normalizeRepoPath` first, so `./_rogo/a.md`, `_rogo\a.md` and `_rogo/`
 * answer as `_rogo/a.md` and `_rogo` do; one that is not a repo path (absolute, or using `..`)
 * and the root `''` are not records. A segment matches whole and by case: `_rogoX/`, `_ROGO/` and
 * `docs/_rogo.md` are not records, and neither is a nested `src/_adf/`.
 */
export function isRogoRecord(path: string): boolean {
  const normal = normalizeRepoPath(path);
  if (normal === null || normal === '') return false;
  const segments = normal.split('/');
  return segments[0] === LEGACY_ROOT || segments.includes(ROGO_DIR);
}
