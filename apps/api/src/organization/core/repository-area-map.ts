import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { compileAreaIndexFromFiles } from '../../governance/core/code-map-driven-governance/area-map.js';
import { getLogger } from '../../logger.js';
import { getGitService } from '../../shared/core/ports/GitService.port.js';
import { getRepositoryService } from './ports/RepositoryService.port.js';

export async function repositoryAreaMap(
  repositoryId: string,
): Promise<CompiledAreaIndex | Pick<CompiledAreaIndex, 'areas' | 'warnings'> | null> {
  const repo = await getRepositoryService().findById(repositoryId);
  if (!repo) return null;
  try {
    const git = getGitService();
    const files = await git.listFilesAtBranch(repo.id, repo.repoUrl, repo.defaultBranch);
    return await compileAreaIndexFromFiles(files, (relPath) =>
      git.readFileAtBranch(repo.id, repo.repoUrl, repo.defaultBranch, relPath),
    );
  } catch (error) {
    const message = errorMessage(error);
    getLogger().warn({ repositoryId, error: message }, 'area_map.compile_failed');
    return { areas: [], warnings: [`area map unavailable: ${message}`] };
  }
}
