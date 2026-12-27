import { listRepoFiles } from '../../../governance/core/code-map-driven-governance/area-map.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getSiblingCheckouts } from '../ports/SiblingCheckouts.port.js';
import { workspaceFileReader } from '../structured-contract/worktree-read.js';
import { pinnedPartsOf, pinnedPathOf, pinnedRepositoriesOf } from './review-repositories.js';

export interface SiblingReads {
  readonly list: () => Promise<readonly string[]>;
  readonly read: (path: string) => Promise<string | null>;
}

interface SiblingFolder {
  readonly folder: string;
  readonly path: string;
}

/** The other repositories a change request's intake read, at the commits it read them. */
export function siblingReadsOf(crOf: () => Promise<ChangeRequest>): SiblingReads {
  let opened: Promise<readonly SiblingFolder[]> | null = null;
  let listed: Promise<readonly string[]> | null = null;
  const dirs = async (): Promise<readonly SiblingFolder[]> => {
    opened ??= siblingFoldersOf(crOf);
    try {
      return await opened;
    } catch (error) {
      opened = null;
      throw error;
    }
  };
  const list = async (): Promise<readonly string[]> => {
    const siblings = await dirs();
    const found = await Promise.all(
      siblings.map(async (dir) => {
        const files = await listRepoFiles(dir.path);
        return files.map((file) => pinnedPathOf(dir.folder, file));
      }),
    );
    return found.flat();
  };
  return {
    list: async () => {
      listed ??= list();
      try {
        return await listed;
      } catch (error) {
        listed = null;
        throw error;
      }
    },
    read: async (path) => {
      const parts = pinnedPartsOf(path);
      if (parts === null) return null;
      const siblings = await dirs();
      const dir = siblings.find((entry) => entry.folder === parts.folder);
      return dir === undefined ? null : await workspaceFileReader(dir.path)(parts.file);
    },
  };
}

async function siblingFoldersOf(
  crOf: () => Promise<ChangeRequest>,
): Promise<readonly SiblingFolder[]> {
  const cr = await crOf();
  const pinned = await pinnedRepositoriesOf(cr);
  if (pinned.length === 0) return [];
  const { dirs } = await getSiblingCheckouts().prepare(
    cr.id,
    pinned.map(({ repositoryId, sha }) => ({ repositoryId, sha })),
  );
  return pinned.flatMap(({ repositoryId, folder }) => {
    const dir = dirs.find((entry) => entry.repositoryId === repositoryId);
    return dir === undefined ? [] : [{ folder, path: dir.path }];
  });
}
