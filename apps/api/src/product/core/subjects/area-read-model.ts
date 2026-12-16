import type {
  InFlightItem,
  ProductAreaWorkSummary,
  ProductShippedWork,
  WorkItem,
} from '@rogo/api-schemas';
import { FeatureActivity } from '../activity/FeatureActivity.js';
import { areaDepth } from '../areas/mapping-rules.js';
import type { Area, ProductWorkLink } from '../domain/types.js';
import { ProductError } from './errors.js';

export interface AreaPath {
  path: string[];
  pathIds: string[];
  depth: number;
}
export function areaPaths(areas: readonly Area[]): Map<string, AreaPath> {
  const byId = new Map(areas.map((area) => [area.id, area]));
  return new Map(
    areas.map((area) => {
      const { level, invalid } = areaDepth(byId, area);
      if (invalid !== null)
        throw new ProductError('INVALID_PARENT', 'Product area hierarchy is invalid');
      const ancestors: Area[] = [area];
      // areaDepth owns integrity and depth; this pass materializes its validated path.
      for (let n = 1; n < level; n += 1) {
        const parent = byId.get(ancestors[0]?.parentId ?? '');
        if (parent === undefined)
          throw new ProductError('INVALID_PARENT', 'Product area parent is missing');
        ancestors.unshift(parent);
      }
      return [
        area.id,
        {
          path: ancestors.map((row) => row.title),
          pathIds: ancestors.map((row) => row.id),
          depth: level,
        },
      ];
    }),
  );
}
export interface ProductReadWork {
  item: WorkItem;
  link: ProductWorkLink | null;
}
export interface MatchedProductReadWork extends ProductReadWork {
  directAreaIds: string[];
  matchedAreaIds: string[];
  match: ProductAreaWorkSummary['match'];
}
export function matchProductWork(
  work: readonly ProductReadWork[],
  paths: ReadonlyMap<string, AreaPath>,
  areaId?: string,
): MatchedProductReadWork[] {
  return work.flatMap((row) => {
    const directAreaIds = row.link?.areaIds ?? [];
    const matchedAreaIds =
      areaId === undefined
        ? directAreaIds
        : directAreaIds.filter((id) => paths.get(id)?.pathIds.includes(areaId));
    if (areaId !== undefined && matchedAreaIds.length === 0) return [];
    let match: ProductAreaWorkSummary['match'] = 'descendant';
    if (directAreaIds.length === 0) match = 'uncategorized';
    else if (areaId === undefined || directAreaIds.includes(areaId)) match = 'direct';
    return [{ ...row, directAreaIds, matchedAreaIds, match }];
  });
}
export function productWorkRollup(
  work: readonly MatchedProductReadWork[],
  flight: readonly InFlightItem[],
) {
  const byWork = new Map(work.map((row) => [row.item.id, row]));
  const items = [
    ...new Map(
      flight
        .filter((row) => row.workItemId !== null && byWork.has(row.workItemId))
        .map((row) => [row.id, row]),
    ).values(),
  ];
  const shippedWork: ProductShippedWork[] = items
    .flatMap((row) => {
      if (row.type !== 'change_request' || row.done?.merged !== true || row.workItemId === null)
        return [];
      return [
        {
          id: row.id,
          number: row.number,
          title: row.title,
          workItemId: row.workItemId,
          directAreaIds: byWork.get(row.workItemId)?.directAreaIds ?? [],
          mergedAt: row.done.mergedAt ?? row.done.at,
          prUrl: row.done.prUrl,
        },
      ];
    })
    .toSorted((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
  return {
    workCount: byWork.size,
    activity: FeatureActivity.of(
      items,
      undefined,
      work.map((row) => row.item),
    ),
    shippedWork,
    searchText: [
      ...work.flatMap((row) => [row.item.displayNumber, row.item.title]),
      ...items.flatMap((row) =>
        row.type === 'intake'
          ? [`Intake ${String(row.number)}`, 'Intake']
          : [row.displayNumber, row.title],
      ),
    ].join(' '),
    items,
  };
}
