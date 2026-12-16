import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { getAreaService } from '../../core/areas/AreaService.js';
import { getFeatureLinkStore } from '../../core/ports/FeatureLinkStore.port.js';
import { getProductWorkService } from '../../core/work/ProductWorkService.js';
import { act, personOf, rememberBefore, reversible, writeOf } from './common.js';

export function areaActs() {
  return [
    act(
      'area_align',
      inputs.area_align,
      (caller, args) => getAreaService().align({ ...writeOf(caller, args), id: args.areaId }),
      (args) => ({ kind: 'area', id: args.areaId }),
    ),
    act(
      'area_create',
      inputs.area_create,
      (caller, args) => getAreaService().create(writeOf(caller, args)),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'area_rename',
      inputs.area_rename,
      async (caller, args) => {
        const before = await rememberBefore(caller, args, () =>
          getAreaService().get(args.customerId, args.areaId),
        );
        const result = await getAreaService().rename({ ...writeOf(caller, args), id: args.areaId });
        return reversible(result, 'area_rename', {
          customerId: args.customerId,
          areaId: args.areaId,
          title: before.title,
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'area', id: args.areaId }),
      true,
    ),
    act(
      'area_reparent',
      inputs.area_reparent,
      async (caller, args) => {
        const before = await rememberBefore(caller, args, () =>
          getAreaService().get(args.customerId, args.areaId),
        );
        const result = await getAreaService().reparent({
          ...writeOf(caller, args),
          id: args.areaId,
        });
        return reversible(result, 'area_reparent', {
          customerId: args.customerId,
          areaId: args.areaId,
          parentId: before.parentId,
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'area', id: args.areaId }),
      true,
    ),
    act(
      'area_archive',
      inputs.area_archive,
      async (caller, args) => {
        const before = await rememberBefore(caller, args, () =>
          getAreaService().get(args.customerId, args.areaId),
        );
        const result = await getAreaService().archive({
          ...writeOf(caller, args),
          id: args.areaId,
        });
        return reversible(result, 'area_archive', {
          customerId: args.customerId,
          areaId: args.areaId,
          archived: before.archivedAt !== null,
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'area', id: args.areaId }),
      true,
      'area.archive',
    ),
    act(
      'area_delete',
      inputs.area_delete,
      (caller, args) => getAreaService().delete({ ...writeOf(caller, args), id: args.areaId }),
      (args) => ({ kind: 'area', id: args.areaId }),
      false,
      'area.delete',
    ),
    act(
      'product_repositories_select',
      inputs.product_repositories_select,
      (caller, args) => getAreaService().repositories(writeOf(caller, args)),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'product_work_create',
      inputs.product_work_create,
      (caller, args) =>
        getProductWorkService().create({ ...args, by: { kind: 'person', sub: personOf(caller) } }),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'work_item_areas_set',
      inputs.work_item_areas_set,
      async (caller, args) => {
        const before = await rememberBefore(caller, args, () =>
          getFeatureLinkStore().getAreas(args.customerId, args.workItemId),
        );
        const result = await getProductWorkService().move(writeOf(caller, args));
        return reversible(result, 'work_item_areas_set', {
          customerId: args.customerId,
          productId: args.productId,
          projectId: args.projectId,
          workItemId: args.workItemId,
          areaIds: before?.areaIds ?? [],
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'work_item', id: args.workItemId }),
      true,
      'product.work.areas',
    ),
  ];
}
