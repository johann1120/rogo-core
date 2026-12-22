// The list across the line (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3): the store answers with ids only, and this names them — projects
// and products from one `OrgDirectory.products` call, functional areas from
// the functional area store in one read per repository, the rows' change
// requests from one `ChangeRequestGateway.summaries` call (stage 2, chunk
// 4d), the systems that created work items from one `Actors.names` call
// (stage 4, 11) — and expands a functional area filter to the areas under it
// before the store sees it.
//
// The store holds a work item's functional areas as they were picked, never
// rewritten when the code map renames or splits one: a former id resolves
// here, on read, both ways — a filter matches the rows still naming its areas
// by an old id, and such a row is named by what it is now
// (_plans/functional-areas/functional-area-hierarchy.md, step 2.4).

import type { WorkItemListNames, WorkItemListQuery, WorkItemListResponse } from '@rogo/api-schemas';
import {
  ancestorsOf,
  descendantsOf,
  type RepositoryAreaMap,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import {
  definitionsOf,
  resolveIds,
} from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { mapsOf } from '../../core/work-items/aids/context.js';
import { displayNumber } from '../../core/work-items/kinds.js';
import { CREATED_BY_PEOPLE } from '../../core/work-items/list.js';
import { comesAfterOf } from '../../core/work-items/order-service.js';
import type { WorkItemListPage } from '../../core/work-items/types.js';
import { isReadyToClose, summariesOf } from '../../core/work-items/work-item-change-requests.js';

import { createdByWire, type SystemNames, systemNamesOf } from './serialise.js';

// `repositoryId:functionalAreaId` → its parts; null for anything else.
function splitAreaKey(key: string): { repositoryId: string; functionalAreaId: string } | null {
  const colon = key.indexOf(':');
  if (colon <= 0 || colon === key.length - 1) return null;
  return { repositoryId: key.slice(0, colon), functionalAreaId: key.slice(colon + 1) };
}

// A filter on a functional area matches it and everything under it, and the
// rows that still name any of those by a former id. A filter naming a former
// id itself (a link saved before a rename) is the areas it became.
export async function expandAreaFilter(keys: readonly string[], viewer: Viewer): Promise<string[]> {
  const parsed = keys.map((key) => splitAreaKey(key)).filter((key) => key !== null);
  const maps = await mapsOf(
    parsed.map((key) => key.repositoryId),
    viewer,
  );
  const out = new Set(keys);
  for (const { repositoryId, functionalAreaId } of parsed) {
    const map = maps.get(repositoryId);
    if (map === undefined) continue;
    const formerly = new Map(
      definitionsOf(map.index).map((definition) => [definition.id, definition.formerly]),
    );
    for (const id of resolveIds(map.index, [functionalAreaId])) {
      for (const covered of [id, ...descendantsOf(map.index, id)]) {
        out.add(`${repositoryId}:${covered}`);
        for (const former of formerly.get(covered) ?? []) out.add(`${repositoryId}:${former}`);
      }
    }
  }
  return [...out];
}

// What a stored id is called now: its own name, or — a former id — the names
// of the functional areas it became, with the path they share. Null when it
// is not in the code map any more.
function nameOf(
  map: RepositoryAreaMap,
  named: ReadonlyMap<string, string>,
  functionalAreaId: string,
): { name: string; path: string[] } | null {
  const current = resolveIds(map.index, [functionalAreaId]).filter((id) => named.has(id));
  if (current.length === 0) return null;
  const paths = current.map((id) => ancestorsOf(map.index, id).toReversed());
  const shared = (paths[0] ?? []).filter((id) => paths.every((path) => path.includes(id)));
  return {
    name: current.map((id) => named.get(id) ?? id).join(', '),
    path: shared.map((id) => named.get(id) ?? id),
  };
}

export function storeQueryOf(query: WorkItemListQuery, functionalAreas: string[] | undefined) {
  return {
    customerId: query.customerId,
    ...(query.kind !== undefined && { kinds: query.kind }),
    ...(query.status !== undefined && { statuses: query.status }),
    ...(functionalAreas !== undefined && { functionalAreas }),
    ...(query.projectId !== undefined && { projectIds: query.projectId }),
    ...(query.createdBy !== undefined && { createdBy: query.createdBy }),
    ...(query.q !== undefined && { q: query.q }),
  };
}

async function namesOf(
  customerId: string,
  page: WorkItemListPage,
  systems: SystemNames,
  viewer: Viewer,
): Promise<WorkItemListNames> {
  const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
  const projects: WorkItemListNames['projects'] = {};
  for (const product of products) {
    for (const project of product.projects) {
      projects[project.id] = {
        name: project.name,
        productId: product.id,
        productName: product.name,
      };
    }
  }
  const repositories = await getOrgDirectory().repositories(
    Object.keys(projects),
    viewer.restrictedTo(),
  );
  const repositoryName = new Map(
    repositories.map((repository) => [repository.id, repository.name]),
  );

  const areaKeys = new Set<string>();
  for (const row of page.rows) {
    for (const area of [...row.functionalAreas, ...(row.rollup?.functionalAreas ?? [])]) {
      areaKeys.add(`${area.repositoryId}:${area.functionalAreaId}`);
    }
  }
  const maps = await mapsOf(
    [...areaKeys].map((key) => splitAreaKey(key)?.repositoryId).filter((id) => id !== undefined),
    viewer,
  );
  const functionalAreas = new Map<string, WorkItemListNames['functionalAreas'][string]>();
  for (const key of areaKeys) {
    const parts = splitAreaKey(key);
    const map = parts === null ? undefined : maps.get(parts.repositoryId);
    if (parts === null || map === undefined) continue;
    const declared = new Map(
      definitionsOf(map.index).map((definition) => [definition.id, definition.name]),
    );
    const named = nameOf(map, declared, parts.functionalAreaId);
    // Not in its code map any more: left out, and the screen marks the id.
    if (named === null) continue;
    functionalAreas.set(key, {
      ...named,
      repositoryName: repositoryName.get(parts.repositoryId) ?? parts.repositoryId,
    });
  }
  return {
    projects,
    functionalAreas: Object.fromEntries(functionalAreas),
    systems: Object.fromEntries([...systems].map(([id, name]) => [id, { name }])),
  };
}

// Every system the Created by counts name (stage 4, 11), so the filter menu can name each; the
// rows' systems are among them.
async function systemsOf(page: WorkItemListPage): Promise<SystemNames> {
  return systemNamesOf(
    Object.keys(page.counts.createdBy)
      .filter((key) => key !== CREATED_BY_PEOPLE)
      .map((systemId) => ({ kind: 'system', systemId })),
  );
}

export async function listResponseOf(
  customerId: string,
  page: WorkItemListPage,
  viewer: Viewer,
): Promise<WorkItemListResponse> {
  const summaries = await summariesOf(
    page.rows.flatMap((row) => row.changeRequestIds),
    viewer,
  );
  const systems = await systemsOf(page);
  const comesAfter = await comesAfterOf(
    customerId,
    page.rows.map((row) => row.id),
    viewer,
  );
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  return {
    data: page.rows.map((row) => ({
      ...row,
      comesAfter: comesAfter.get(row.id) ?? [],
      readyToClose: isReadyToClose(
        row,
        row.changeRequestIds.flatMap((id) => byId.get(id) ?? []),
      ),
      createdBy: createdByWire(row.createdBy, systems),
      displayNumber: displayNumber(row.kind, row.number),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    total: page.total,
    customerTotal: page.customerTotal,
    counts: page.counts,
    names: await namesOf(customerId, page, systems, viewer),
    changeRequests: Object.fromEntries(summaries.map((summary) => [summary.id, summary])),
  };
}
