// A run's reads of the code map (model-step-tools 5.4), per repository, in place of a model
// reading `_rogo/policy.yaml` and `functional-area-list.yaml` by hand: the areas and labels of
// paths (`resolveLabels`), the policy governing a folder (`governingPolicy`), each area's compiled
// rigor (`compiledRigorOf`), the change request's own functional area list, and whether a new id
// collides (`newFunctionalAreaCollisions`). Each answer is the code map's own function; nothing here
// decides anything they do not.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { compiledRigorOf, definitionsOf } from './hierarchy.js';
import { governingPolicy, knownAreaIds, resolveLabels } from './labels.js';
import { newFunctionalAreaCollisions } from './new-functional-areas.js';

// One repository the run reads: a change request's worktree, or one of an intake's checkouts.
export interface CodeMapRepository {
  readonly name: string;
  readonly index: () => Promise<CompiledAreaIndex>;
}

export interface RunCodeMap {
  readonly repositories: readonly CodeMapRepository[];
  // The change request's areas, as every reader takes them; null when it has none yet, or the run
  // is not a change request's.
  readonly crAreas: () => Promise<{ primary: string; touched: readonly string[] } | null>;
}

export const CODE_MAP_QUESTIONS = ['area_of', 'policy_of', 'rigor', 'areas', 'check_id'] as const;
export type CodeMapQuestion = (typeof CODE_MAP_QUESTIONS)[number];

export interface CodeMapQuery {
  readonly question: CodeMapQuestion;
  readonly repository?: string;
  readonly paths?: readonly string[];
  readonly folder?: string;
  readonly area?: string;
  readonly id?: string;
}

export class CodeMapReadRefused extends Error {
  override readonly name = 'CodeMapReadRefused';
}

function repositoryOf(map: RunCodeMap, name: string | undefined): CodeMapRepository {
  if (name === undefined) {
    const only = map.repositories[0];
    if (only !== undefined && map.repositories.length === 1) return only;
    throw new CodeMapReadRefused(
      `Name the repository: one of ${map.repositories.map((repo) => repo.name).join(', ') || 'none'}.`,
    );
  }
  const found = map.repositories.find((repo) => repo.name === name);
  if (found === undefined)
    throw new CodeMapReadRefused(
      `No repository "${name}": one of ${map.repositories.map((repo) => repo.name).join(', ')}.`,
    );
  return found;
}

function repoPathOf(raw: string): string {
  const path = normalizeRepoPath(raw);
  if (path === null || path.split('/').includes('..'))
    throw new CodeMapReadRefused(`"${raw}" is not a repository-relative path.`);
  return path;
}

function areaOf(index: CompiledAreaIndex, paths: readonly string[] | undefined) {
  if (paths === undefined || paths.length === 0)
    throw new CodeMapReadRefused('area_of needs `paths`.');
  return {
    paths: paths.map((raw) => ({ path: raw, ...resolveLabels(index, repoPathOf(raw)) })),
  };
}

function policyOf(index: CompiledAreaIndex, folder: string | undefined) {
  if (folder === undefined) throw new CodeMapReadRefused('policy_of needs `folder`.');
  const dir = folder === '' || folder === '.' ? '' : repoPathOf(folder);
  // The policy in the folder itself, else the deepest one above it: what governs its files.
  const policy =
    index.areas.find((entry) => entry.dir === dir) ??
    governingPolicy(index, dir === '' ? 'x' : `${dir}/x`);
  return { folder: dir, policy };
}

async function rigorOf(map: RunCodeMap, index: CompiledAreaIndex, area: string | undefined) {
  const cr = area === undefined ? await map.crAreas() : null;
  const crIds = cr === null ? [] : [cr.primary, ...cr.touched];
  const ids = area === undefined ? crIds : [area];
  if (ids.length === 0)
    throw new CodeMapReadRefused('The change request names no areas yet: pass `area`.');
  return { rigor: ids.map((id) => ({ area: id, rigor: compiledRigorOf(index, id) })) };
}

async function areasOf(map: RunCodeMap, index: CompiledAreaIndex) {
  return {
    changeRequest: await map.crAreas(),
    defined: definitionsOf(index).map((definition) => ({
      id: definition.id,
      name: definition.name,
      purpose: definition.purpose,
      parent: definition.parent,
      crossCutting: definition.crossCutting,
    })),
  };
}

function checkId(index: CompiledAreaIndex, id: string | undefined) {
  if (id === undefined) throw new CodeMapReadRefused('check_id needs `id`.');
  const collides = newFunctionalAreaCollisions([id], knownAreaIds(index)).length > 0;
  return {
    id,
    collides,
    says: collides
      ? `"${id}" collides: the map declares it (a former id included), or it is "unmapped".`
      : `"${id}" is free: the map declares no area by that id.`,
  };
}

/** One question of the code map, answered by its own functions for one repository. */
export async function readCodeMap(map: RunCodeMap, query: CodeMapQuery): Promise<unknown> {
  const repository = repositoryOf(map, query.repository);
  const index = await repository.index();
  const answer = await answerOf(map, index, query);
  return { repository: repository.name, ...(answer as object) };
}

async function answerOf(
  map: RunCodeMap,
  index: CompiledAreaIndex,
  query: CodeMapQuery,
): Promise<unknown> {
  switch (query.question) {
    case 'area_of': {
      return areaOf(index, query.paths);
    }
    case 'policy_of': {
      return policyOf(index, query.folder);
    }
    case 'rigor': {
      return await rigorOf(map, index, query.area);
    }
    case 'areas': {
      return await areasOf(map, index);
    }
    case 'check_id': {
      return checkId(index, query.id);
    }
  }
}

/** A repository whose index is compiled once, on its first read. */
export function lazyCodeMapRepository(
  name: string,
  compile: () => Promise<CompiledAreaIndex>,
): CodeMapRepository {
  let compiled: Promise<CompiledAreaIndex> | null = null;
  return {
    name,
    index: () => {
      compiled ??= compile();
      return compiled;
    },
  };
}
