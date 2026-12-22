import type { AidDraft, WorkItemFunctionalArea } from '@rogo/api-schemas';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { FunctionalAreaSuggestions } from '../../../work-tracking/core/ports/FunctionalAreaSuggestions.port.js';

export interface ProjectChoice {
  projectId: string;
  functionalAreas: WorkItemFunctionalArea[];
}

export async function chooseProjects(
  org: Pick<IOrgDirectory, 'repositories'>,
  suggest: FunctionalAreaSuggestions,
  draft: AidDraft,
  viewer: Viewer,
): Promise<ProjectChoice[]> {
  const repositories = await org.repositories(draft.projectIds);
  const eligible = new Map(
    repositories
      .filter((repo) => draft.projectIds.includes(repo.projectId))
      .map((repo) => [repo.id, repo.projectId]),
  );
  const choices = new Map<string, ProjectChoice>();
  for (const { repositoryId, functionalAreaId } of await suggest(draft, viewer)) {
    const projectId = eligible.get(repositoryId);
    if (!projectId) continue;
    const choice = choices.get(projectId) ?? {
      projectId,
      functionalAreas: [] as WorkItemFunctionalArea[],
    };
    choice.functionalAreas.push({ repositoryId, functionalAreaId });
    choices.set(projectId, choice);
  }
  if (choices.size > 0) return [...choices.values()];
  const ids = [...new Set(eligible.values())];
  return ids.length === 1 && ids[0] ? [{ projectId: ids[0], functionalAreas: [] }] : [];
}
