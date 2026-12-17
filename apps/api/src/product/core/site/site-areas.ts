import type { SiteArea } from '@rogo/site-api';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import { canAddArea } from '../areas/hierarchy.js';
import type { Area } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';

export interface SiteAreaPlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
}

interface Deps {
  areas: Pick<IAreaStore, 'ofProduct'>;
  synchronization: Pick<AreaSynchronizationService, 'choices'>;
}

export async function visibleSiteAreas(deps: Deps, place: SiteAreaPlace): Promise<Area[]> {
  const areas = await deps.areas.ofProduct(place.customerId, place.productId);
  return areas;
}

export async function siteAreaTree(
  deps: Deps & { synchronization: Pick<AreaSynchronizationService, 'depth'> },
  place: SiteAreaPlace,
) {
  const areas = await visibleSiteAreas(deps, place);
  const depth = await deps.synchronization.depth(place.customerId);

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
