// "Suggested" functional areas under the picker: the areas of the chosen
// projects' repositories the draft looks like it touches, the primary first,
// each with its reason (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b). A question to Ask over each area's code map line; an answer
// naming an area not among them, or one the draft already has, is dropped.
// Every definition of the map is a candidate, a folderless one included, at
// any depth; an area the draft names by a former id counts as the areas it
// became (_plans/functional-areas/functional-area-hierarchy.md, Phase 2).

import type { AidDraft, SuggestedFunctionalArea } from '@rogo/api-schemas';
import { z } from 'zod';
import { areaListLines } from '../../../../governance/core/code-map-driven-governance/brief.js';
import type { RepositoryAreaMap } from '../../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { resolveIds } from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import {
  declaredAreas,
  resolveLabels,
} from '../../../../governance/core/code-map-driven-governance/labels.js';
import { ask } from '../../../../models/core/ask/ask.js';
import {
  getOrgDirectory,
  type OrgRepository,
} from '../../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import { namedPathsIn } from '../../../../shared/core/domain/named-paths.js';
import { kindRules } from '../kinds.js';

import { instructionsSection, mapsOf, repositoryInstructions } from './context.js';

export const SUGGEST_FUNCTIONAL_AREAS = 'suggest_functional_areas';

const answerSchema = z.object({
  areas: z
    .array(
      z.object({
        repository: z.string().min(1).max(10),
        functionalArea: z.string().min(1).max(64),
        reason: z.string().min(1).max(300),
      }),
    )
    .max(3),
});

interface Candidates {
  // The prompt's lines: each repository's key and name, then its code map lines.
  sections: string[];
  // `R1:auth` → the area; the ones the draft already has are not here.
  known: Map<string, { repositoryId: string; functionalAreaId: string }>;
  firstRepositoryId: string | null;
}

// Each repository by a short key the model can repeat back exactly.
function candidatesOf(
  repositories: readonly OrgRepository[],
  maps: ReadonlyMap<string, RepositoryAreaMap>,
  taken: ReadonlySet<string>,
): Candidates {
  const keyed = repositories
    .filter((repository) => maps.has(repository.id))
    .map((repository, i) => ({ key: `R${String(i + 1)}`, repository }));
  const sections: string[] = [];
  const known = new Map<string, { repositoryId: string; functionalAreaId: string }>();
  for (const { key, repository } of keyed) {
    const map = maps.get(repository.id);
    // One per definition (`declaredAreas` lists the central list's in its
    // order, folderless ones included), listed as the hierarchy
    // (`areaListLines`, functional-area-hierarchy 4.4).
    const areas = map === undefined ? [] : declaredAreas(map.index);
    if (map === undefined || areas.length === 0) continue;
    sections.push(`Repository ${key} (${repository.name}):`, ...areaListLines(map.index), '');
    for (const area of areas.filter((a) => !taken.has(`${repository.id}:${a.area}`))) {
      known.set(`${key}:${area.area}`, {
        repositoryId: repository.id,
        functionalAreaId: area.area,
      });
    }
  }
  return { sections, known, firstRepositoryId: keyed[0]?.repository.id ?? null };
}

// Repository paths a draft names in its title or description (`admin/web/src/chat`, `src/a.ts`).
function namedPathsOf(draft: AidDraft): string[] {
  return namedPathsIn(`${draft.title}\n${draft.description}`, { fileNames: true });
}

// Each area a named path resolves to across the projects' repositories (former ids resolved), with
// the paths that reached it.
function pathHitsOf(
  draft: AidDraft,
  repositories: readonly OrgRepository[],
  maps: ReadonlyMap<string, RepositoryAreaMap>,
): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const path of namedPathsOf(draft)) {
    for (const repository of repositories) {
      const map = maps.get(repository.id);
      const labels = map === undefined ? null : resolveLabels(map.index, path);
      if (map === undefined || labels === null || labels.unclaimed || labels.areas.length === 0)
        continue;
      for (const id of resolveIds(map.index, labels.areas)) {
        const key = `${repository.id}:${id}`;
        hits.set(key, [...(hits.get(key) ?? []), path]);
      }
    }
  }
  return hits;
}

function codeList(paths: readonly string[]): string {
  return paths.map((path) => `\`${path}\``).join(', ');
}

/**
 * The answer the code map gives alone (model-step-tools 13.2), or null when it does not settle one
 * area: every path the draft names that a policy claims resolves — across the projects'
 * repositories, a former id as the area it became — to one and the same area not already taken;
 * or, with no such path, the projects' repositories hold exactly one area to suggest, a folderless
 * one included. Anything else is the model's, as before.
 */
export function suggestionFromCodeMap(
  draft: AidDraft,
  repositories: readonly OrgRepository[],
  maps: ReadonlyMap<string, RepositoryAreaMap>,
  candidates: Candidates,
): SuggestedFunctionalArea[] | null {
  const hits = pathHitsOf(draft, repositories, maps);
  if (hits.size > 0) {
    if (hits.size !== 1) return null;
    const [[key, paths] = ['', []]] = [...hits];
    const area = [...candidates.known.values()].find(
      (known) => `${known.repositoryId}:${known.functionalAreaId}` === key,
    );
    if (area === undefined) return null;
    return [
      {
        ...area,
        reason: `The code map puts ${codeList(paths)}, which the draft names, in ${area.functionalAreaId}.`,
      },
    ];
  }
  if (candidates.known.size !== 1) return null;
  const [only] = [...candidates.known.values()];
  if (only === undefined) return null;
  return [
    {
      ...only,
      reason: `It is the one functional area the chosen projects' code map defines that the draft does not name yet.`,
    },
  ];
}

export async function suggestFunctionalAreas(
  draft: AidDraft,
  viewer: Viewer,
  signal?: AbortSignal,
): Promise<SuggestedFunctionalArea[]> {
  if (draft.title.trim() === '' || draft.projectIds.length === 0) return [];
  const repositories = await getOrgDirectory().repositories(
    draft.projectIds,
    viewer.restrictedTo(),
  );
  const maps = await mapsOf(
    repositories.map((r) => r.id),
    viewer,
  );
  // What the draft already names, as it is now: a former id is the areas it
  // became, so none of those is suggested again.
  const taken = new Set(
    draft.functionalAreas.flatMap((a) => {
      const map = maps.get(a.repositoryId);
      const ids =
        map === undefined ? [a.functionalAreaId] : resolveIds(map.index, [a.functionalAreaId]);
      return ids.map((id) => `${a.repositoryId}:${id}`);
    }),
  );

  const candidates = candidatesOf(repositories, maps, taken);
  const { sections, known, firstRepositoryId } = candidates;
  if (known.size === 0) return [];
  // The code map settles it alone: no model is asked (13.2).
  const settled = suggestionFromCodeMap(draft, repositories, maps, candidates);
  if (settled !== null) return settled;

  const instructions = instructionsSection(
    repositoryInstructions(maps, SUGGEST_FUNCTIONAL_AREAS, draft.functionalAreas),
  );
  const prompt =
    [
      `Someone is adding a work item (${kindRules(draft.kind).noun}). Which functional areas of the code will it touch?`,
      '',
      `Title: ${draft.title}`,
      `${kindRules(draft.kind).descriptionLabel}: ${draft.description === '' ? '(not written yet)' : draft.description}`,
      '',
      "The functional areas, from each repository's code map (an indented one is part of the one above it):",
      ...sections,
      'Name at most three, the one it is mostly about first, each as specific as the draft supports, by its repository key and its id, with one sentence saying why. Name none rather than guess.',
    ].join('\n') + instructions;

  const answer = await ask({
    purpose: SUGGEST_FUNCTIONAL_AREAS,
    prompt,
    output: {
      description:
        'The functional areas the work item touches, the primary first: at most three, each as its repository key (`R1`) and area id, with one sentence of reason.',
      schema: answerSchema,
      example: {
        areas: [
          { repository: 'R1', functionalArea: 'auth', reason: 'It changes how login works.' },
        ],
      },
    },
    scope: {
      clientId: draft.clientId,
      customerId: draft.customerId,
      repositoryId: firstRepositoryId,
    },
    ...(signal !== undefined && { signal }),
  });
  if (!answer.ok) return [];
  const out: SuggestedFunctionalArea[] = [];
  const seen = new Set<string>();
  for (const item of answer.value.areas) {
    const key = `${item.repository.trim().toUpperCase()}:${item.functionalArea.trim()}`;
    const area = known.get(key);
    if (area === undefined || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...area, reason: item.reason });
  }
  return out;
}
