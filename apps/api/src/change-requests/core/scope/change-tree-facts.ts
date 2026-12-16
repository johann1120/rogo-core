// One range owner for a change's actual paths. Reports never stand in for Git's tree.
import type { CompiledAreaIndex } from '@rogo/api-schemas';

import {
  compileAreaIndex,
  compileAreaIndexFromFiles,
} from '../../../governance/core/code-map-driven-governance/area-map.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService, type IGitService } from '../../../shared/core/ports/GitService.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';

export type ChangeTreeOwner = Pick<
  ChangeRequest,
  'id' | 'repositoryId' | 'targetBranch' | 'featureBranchName' | 'baseSha'
>;

/** Recorded ancestry wins; old changes without it retain their explicit merge-base fallback. */
export async function changeBaseOf(
  cr: ChangeTreeOwner,
  git: Pick<IGitService, 'mergeBase'>,
): Promise<string> {
  if (cr.baseSha != null) return cr.baseSha;
  if (cr.featureBranchName === null)
    throw new Error(`change request ${cr.id} has no feature branch`);
  const base =
    (await git.mergeBase(cr.repositoryId, `origin/${cr.targetBranch}`, cr.featureBranchName)) ??
    (await git.mergeBase(cr.repositoryId, cr.targetBranch, cr.featureBranchName));
  if (base === null) throw new Error(`change request ${cr.id} has no readable merge base`);
  return base;
}

export interface ChangeTreeFacts {
  readonly changed: string[];
  readonly index: CompiledAreaIndex;
  readonly baseIndex: CompiledAreaIndex;
  readonly baseSha: string;
  readonly basePaths: string[];
}

export async function readChangeTreeFacts(input: {
  changeRequestId: string;
  worktreePath: string;
}): Promise<ChangeTreeFacts> {
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) throw new Error(`change request ${input.changeRequestId} not found`);
  const git = getGitService();
  const baseSha = await changeBaseOf(cr, git);
  // The change against its base — the `cr` scope (`cr-changes.ts`).
  const range = { from: baseSha, to: null };
  const rows = await git.changedFiles(cr.repositoryId, cr.id, range.from, range.to);
  const changed = changedPathsOf(rows);
  const basePaths = await git.listFilesAtSha(cr.repositoryId, baseSha, '');
  const [index, baseIndex] = await Promise.all([
    compileAreaIndex(input.worktreePath),
    compileAreaIndexFromFiles(basePaths, (relPath) =>
      git.readFileAtSha(cr.repositoryId, baseSha, relPath),
    ),
  ]);
  return { changed, index, baseIndex, baseSha, basePaths };
}

export function changedPathsOf(
  rows: readonly { readonly path: string; readonly from?: string }[],
): string[] {
  return [
    ...new Set(rows.flatMap((row) => (row.from === undefined ? [row.path] : [row.path, row.from]))),
  ];
}
