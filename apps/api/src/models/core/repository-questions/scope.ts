import { truncate } from '@rogo/api-schemas/primitives';
import { compileAreaIndexFromFiles } from '../../../governance/core/code-map-driven-governance/area-map.js';
import { getFunctionalAreaStore } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { definitionsOf } from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import {
  hasCodeMap,
  isInvalid,
} from '../../../governance/core/code-map-driven-governance/labels.js';
import { getLogger } from '../../../logger.js';
import {
  getOrgDirectory,
  type IOrgDirectory,
} from '../../../organization/core/ports/OrgDirectory.port.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { historyEvent } from '../../../shared/core/domain/question-history.js';
import { getGitService, type IGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  getRepositoryFunctionalAreas,
  type RepositoryFunctionalAreas,
} from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type { RepositoryQuestion, RepositorySelection } from '../ports/RepositoryQuestions.port.js';

export interface PinnedRepository {
  readonly repositoryId: string;
  readonly revision: string;
  readonly aliases: readonly string[];
  readonly responsibilities: string;
  readonly product: string;
}

export type QuestionScope =
  | { ok: true; repositories: readonly PinnedRepository[] }
  | { ok: false; failure: 'forbidden' | 'unavailable' | 'stopped' | 'timeout' | 'invalid' };

export interface QuestionScopeDependencies {
  directory: Pick<IOrgDirectory, 'products' | 'repositories' | 'placeOf'>;
  repository: (
    id: string,
  ) => Promise<{ projectId: string; description: string | null; isActive: boolean } | null>;
  areas: RepositoryFunctionalAreas;
  refresh: (id: string) => Promise<string | null>;
  git: Pick<IGitService, 'listFilesAtSha' | 'readFileAtSha'>;
}

function defaults(): QuestionScopeDependencies {
  return {
    directory: getOrgDirectory(),
    repository: (id) => getRepositoryService().findById(id),
    areas: getRepositoryFunctionalAreas(),
    refresh: async (id) => {
      const map = await getFunctionalAreaStore().refresh(id);
      return map?.headSha ?? null;
    },
    git: getGitService(),
  };
}

interface Selection {
  repositoryId: string;
  product: string;
  description: string | null;
  entries: RepositorySelection[];
}

async function pin(
  { repositoryId, product, description, entries }: Selection,
  deps: QuestionScopeDependencies,
): Promise<PinnedRepository | null> {
  const revision = await deps.refresh(repositoryId);
  if (
    !revision ||
    entries.some((entry) => entry.revision !== undefined && entry.revision !== revision)
  )
    return null;
  const published = await deps.areas.of(repositoryId);
  if (published?.headSha !== revision || (published.status !== 'ok' && published.status !== 'none'))
    return null;
  const files = await deps.git.listFilesAtSha(repositoryId, revision, '');
  if (files.length === 0) return null;
  const index = await compileAreaIndexFromFiles(files, (path) =>
    deps.git.readFileAtSha(repositoryId, revision, path),
  );
  const mapped = hasCodeMap(index);
  if (isInvalid(index) || index.errors.length > 0 || mapped !== (published.status === 'ok'))
    return null;
  const definitions = definitionsOf(index);
  const available = new Map(published.areas.map((area) => [area.id, area]));
  if (
    (mapped && definitions.length === 0) ||
    available.size !== definitions.length ||
    definitions.some(({ id, name, purpose, parent }) => {
      const area = available.get(id);
      return area?.name !== name || area.purpose !== purpose || area.parent !== parent;
    })
  )
    return null;
  if (!mapped)
    historyEvent({
      stage: 'setup',
      operation: 'code_map',
      repositoryId,
      revision,
      result: 'skipped',
      cause: 'no_code_map',
      action: 'read_source',
    });
  const aliases = [
    ...new Set(entries.flatMap(({ alias }) => (alias?.trim() ? [alias.trim()] : []))),
  ];
  const responsibilities = [
    description?.trim() ? description.trim() : 'Repository description missing.',
    ...entries.flatMap((entry) =>
      entry.description?.trim() ? [`${entry.alias ?? 'Module'}: ${entry.description.trim()}`] : [],
    ),
    mapped
      ? truncate(
          definitions.map(({ id, name, purpose }) => `${id} ${name}: ${purpose}`).join('\n'),
          4000,
          { noting: true },
        )
      : 'No code map. Verify responsibilities from the pinned source. Module names alone are not evidence.',
  ].join('\n');
  return { repositoryId, product, revision, aliases, responsibilities };
}

function interruption(request: RepositoryQuestion): QuestionScope | null {
  if (request.signal?.aborted) return { ok: false, failure: 'stopped' };
  if (!Number.isFinite(request.deadlineMs) || Date.now() >= request.deadlineMs)
    return { ok: false, failure: 'timeout' };
  return null;
}

export async function repositoryProductScope(
  directory: QuestionScopeDependencies['directory'],
  customerId: string,
  ids: readonly string[],
  productId?: string,
  projectIds: readonly string[] = [],
) {
  const first = ids.at(0);
  if (!first) return null;
  const place = await directory.placeOf('repository', first);
  const selected = productId ?? place?.productId;
  if (!selected) return null;
  const products = await directory.products(customerId);
  const product = products.find((p) => p.id === selected && p.customerId === customerId);
  if (!product) return null;
  const projects = new Set(product.projects.map((project) => project.id));
  if (projectIds.some((id) => !projects.has(id))) return null;
  const visible = await directory.repositories([...projects]);
  const allowed = new Map(
    visible.filter((repo) => projects.has(repo.projectId)).map((repo) => [repo.id, repo]),
  );
  if (ids.some((id) => !allowed.has(id))) return null;
  return { product, allowed };
}

export async function resolveQuestionScope(
  request: RepositoryQuestion,
  deps: QuestionScopeDependencies = defaults(),
): Promise<QuestionScope> {
  const stopped = interruption(request);
  if (stopped) return stopped;
  if (!request.question.trim() || request.repositories.length === 0)
    return { ok: false, failure: 'invalid' };
  try {
    const scope = await repositoryProductScope(
      deps.directory,
      request.customerId,
      request.repositories.map((entry) => entry.repositoryId),
      request.productId,
      request.projectIds,
    );
    if (!scope) return { ok: false, failure: 'forbidden' };
    const { product, allowed } = scope;
    const selected: Selection[] = [];
    const grouped = new Map<string, RepositorySelection[]>();
    for (const entry of request.repositories) {
      const group = grouped.get(entry.repositoryId) ?? [];
      group.push(entry);
      grouped.set(entry.repositoryId, group);
    }
    for (const [repositoryId, entries] of grouped) {
      const owner = allowed.get(repositoryId);
      if (
        !owner ||
        entries.some(
          (entry) => entry.projectId !== undefined && entry.projectId !== owner.projectId,
        ) ||
        !(await request.authorize(repositoryId))
      )
        return { ok: false, failure: 'forbidden' };
      const repo = await deps.repository(repositoryId);
      if (!repo?.isActive || repo.projectId !== owner.projectId)
        return { ok: false, failure: 'forbidden' };
      if (
        new Set(entries.flatMap(({ revision }) => (revision === undefined ? [] : [revision])))
          .size > 1
      )
        return { ok: false, failure: 'invalid' };
      selected.push({
        repositoryId,
        product: product.name,
        description: repo.description,
        entries,
      });
    }
    const interrupted = interruption(request);
    if (interrupted) return interrupted;
    const repositories = await Promise.all(
      selected.map(async (selection) => {
        const repository = await pin(selection, deps);
        if (!repository)
          historyEvent({
            stage: 'setup',
            operation: 'pin',
            repositoryId: selection.repositoryId,
            result: 'failed',
            cause: 'revision_or_map_unavailable',
            action: 'review',
          });
        return repository;
      }),
    );
    const complete = repositories.filter((result) => result !== null);
    return (
      interruption(request) ??
      (complete.length === selected.length
        ? { ok: true, repositories: complete }
        : { ok: false, failure: 'unavailable' })
    );
  } catch {
    getLogger().warn(
      { questionId: request.questionId, customerId: request.customerId },
      'repository_question.scope_unavailable',
    );
    return interruption(request) ?? { ok: false, failure: 'unavailable' };
  }
}
