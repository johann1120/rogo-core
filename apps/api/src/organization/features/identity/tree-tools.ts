import type {
  CreateRepositoryInput,
  UpdateRepositoryInput,
} from '../../../change-requests/core/domain/inputs.js';
import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import type { Repository } from '../../../shared/core/domain/types.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getOrgSetup } from '../../core/ports/OrgSetup.port.js';
import { getRepositoryService } from '../../core/ports/RepositoryService.port.js';
import { repositoryAreaMap } from '../../core/repository-area-map.js';
import { siteAdmin } from './site-refusals.js';

const notFound = () => new HttpError(404, 'NOT_FOUND', 'Not found.');

const repositoryFacts = (repo: Repository) => ({
  id: repo.id,
  projectId: repo.projectId,
  name: repo.name,
  description: repo.description,
  repoUrl: repo.repoUrl,
  defaultBranch: repo.defaultBranch,
  clonePath: repo.clonePath,
  isActive: repo.isActive,
});

async function repositoriesAll(): Promise<Repository[]> {
  const found: Repository[] = [];
  let cursor: string | null = null;
  do {
    const page = await getRepositoryService().list({
      limit: 100,
      ...(cursor !== null && { cursor }),
    });
    found.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return found;
}

async function refuseTakenName(projectId: string, name: string, self: string | null) {
  const all = await repositoriesAll();
  if (all.some((r) => r.projectId === projectId && r.name === name && r.id !== self))
    throw new HttpError(409, 'NAME_TAKEN', `Another repository there is named ${name}.`);
}

export const TREE_TOOLS = {
  repositories_list: {
    effect: 'read',
    description:
      'The registered repositories, all of them, a project’s (`projectId`) or one (`repositoryId`): URL, default branch, folder, and whether each is on. Git settings are in repo_git_read.',
    run: async (_by, { projectId, repositoryId }) => {
      const all = await repositoriesAll();
      return {
        repositories: all
          .filter(
            (repo) =>
              (projectId === undefined || repo.projectId === projectId) &&
              (repositoryId === undefined || repo.id === repositoryId),
          )
          .map((repo) => repositoryFacts(repo)),
      };
    },
  },
  repository_register: {
    effect: 'act',
    description:
      'Register a repository in a project: `name`, `repoUrl` and `defaultBranch`. Rogo can then read it and open change requests on it.',
    run: async (_by, body) => {
      await refuseTakenName(body.projectId, body.name, null);
      return repositoryFacts(await getRepositoryService().create(body as CreateRepositoryInput));
    },
  },
  repository_edit: {
    effect: 'act',
    description:
      'Change a repository’s name, description, URL, default branch or folder, or switch it off. What you leave out stays. Git settings are repo_git_set’s.',
    run: async (_by, { repositoryId, ...patch }) => {
      const repo = await getRepositoryService().findById(repositoryId);
      if (repo === null) throw notFound();
      if (patch.name !== undefined) await refuseTakenName(repo.projectId, patch.name, repo.id);
      return repositoryFacts(
        await getRepositoryService().update(repositoryId, patch as UpdateRepositoryInput),
      );
    },
  },
  repository_delete: {
    effect: 'act',
    description:
      'Delete a repository from Rogo with every change request in it, for good. Read org_delete_preview first (`level: "repository"`) and send its `name` and `goesWith` as they are: the person approves exactly those. The repository on GitHub stays.',
    run: async (_by, { repositoryId, ...approved }) => {
      await siteAdmin(getOrgSetup().remove({ level: 'repository', id: repositoryId, ...approved }));
      return { removed: approved.name, goesWith: approved.goesWith };
    },
  },
  repository_area_map: {
    effect: 'read',
    description:
      'The functional areas of a repository’s code map, as it is on the default branch now, with what is wrong in it.',
    run: async (_by, { repositoryId }) => {
      const map = await repositoryAreaMap(repositoryId);
      if (map === null) throw notFound();
      return map;
    },
  },
  org_edit: {
    effect: 'act',
    description:
      'Change the name or description of a client, customer, product or project (`level`, and `id` from org_list), or switch it off with `isActive: false`. What you leave out stays.',
    run: (_by, args) => siteAdmin(getOrgSetup().edit(args)),
  },
  org_delete_preview: {
    effect: 'read',
    description:
      'What is deleted with a client, customer, product, project or repository: how many of each kind go with it.',
    run: (_by, { level, id }) => siteAdmin(getOrgSetup().previewDelete(level, id)),
  },
  org_delete: {
    effect: 'act',
    description:
      'Delete a client, customer, product or project with everything under it, for good. Read org_delete_preview first and send its `name` and `goesWith` as they are: the person approves exactly those. Refused when they changed since.',
    run: async (_by, args) => {
      await siteAdmin(getOrgSetup().remove(args));
      return { removed: args.name, goesWith: args.goesWith };
    },
  },
} as const satisfies Partial<EditorTools>;
