import type { SiteArea } from '@rogo/site-api';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import { canAddArea } from '../areas/hierarchy.js';
import type { Area } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import { areaRepository } from '../subjects/ProductAreaReads.js';

export interface SiteAreaPlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
}

interface Deps {
  areas: Pick<IAreaStore, 'ofProduct'>;
  synchronization: Pick<AreaSynchronizationService, 'choices'>;
}

function withAncestors(kept: ReadonlySet<string>, byId: ReadonlyMap<string, Area>): Set<string> {
  const shown = new Set<string>();
  for (const id of kept) {
    let current = byId.get(id);
    while (current !== undefined && !shown.has(current.id)) {
      shown.add(current.id);
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
  }
  return shown;
}

async function selection(deps: Deps, place: SiteAreaPlace) {
  const areas = await deps.areas.ofProduct(place.customerId, place.productId);
  if (place.projectIds === null) return { areas };
  const projects = new Set(place.projectIds);
  const choices = await deps.synchronization.choices(place.customerId, place.productId);
  const byId = new Map(areas.map((area) => [area.id, area]));
  const own = new Set<string>();
  for (const area of areas) {
    const repository = areaRepository(area, byId, choices);
    if (repository && projects.has(repository.projectId)) own.add(area.id);
  }
  const shown = withAncestors(own, byId);
  return { areas: areas.filter((area) => shown.has(area.id)), depth: choices.enforcedDepth };
}

export async function visibleSiteAreas(deps: Deps, place: SiteAreaPlace): Promise<Area[]> {
  const { areas } = await selection(deps, place);
  return areas;
}

export async function siteAreaTree(
  deps: Deps & { synchronization: Pick<AreaSynchronizationService, 'depth'> },
  place: SiteAreaPlace,
) {
  const selected = await selection(deps, place);
  const depth = selected.depth ?? (await deps.synchronization.depth(place.customerId));
  const areas = selected.areas;
  const rows = new Map(areas.map((area) => [area.id, area]));
  const seen = new Map<string | null, number>();
  const data: SiteArea[] = areas.map((area) => {
    const order = seen.get(area.parentId) ?? 0;
    seen.set(area.parentId, order + 1);
    return {
      id: area.id,
      name: area.title,
      parentId: area.parentId,
      order,
      archived: area.archivedAt !== null,
      version: area.version,
      canAdd: canAddArea(rows, area.id, depth),
    };
  });
  return { data, canAddRoot: canAddArea(rows, null, depth) };
}
