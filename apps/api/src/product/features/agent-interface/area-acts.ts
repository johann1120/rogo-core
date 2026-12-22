import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { siteEditRequestBodySchema } from '@rogo/site-api';
import { z } from 'zod';
import { siteProductAccess } from '../../../organization/core/ports/SiteCallers.port.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import { getAreaService } from '../../core/areas/AreaService.js';
import { getFeatureLinkStore } from '../../core/ports/FeatureLinkStore.port.js';
import { getSiteRequests } from '../../core/site/site-requests.js';
import { getSiteWrites } from '../../core/site/site-writes.js';
import { ProductError } from '../../core/subjects/errors.js';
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
      (caller, args, viewer) =>
        getAreaService().delete({ ...writeOf(caller, args), id: args.areaId }, viewer),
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
      'product_work_edit',
      inputs.product_work_edit,
      async (caller, args, viewer) => {
        const sub = personOf(caller);
        const subject = parseSiteSubject(sub);
        if (!subject) throw new ProductError('NOT_FOUND', 'Request unavailable');
        const { customerId, productId, workItemId } = args;
        const site = { id: subject.siteId, customerId };
        const scope = await siteProductAccess(viewer, site, productId, 'work.edit');
        if (scope.status !== 200) throw new ProductError('NOT_FOUND', 'Request unavailable');
        const before = await rememberBefore(caller, args, () =>
          getSiteRequests().one(scope.place, subject.personId, workItemId, viewer),
        );
        if (!before) throw new ProductError('NOT_FOUND', 'Request unavailable');
        const result = await getSiteWrites().editRequest(
          scope.place,
          { ...subject, actor: { kind: 'person', sub, site, personId: subject.personId } },
          workItemId,
          siteEditRequestBodySchema.parse({ ...args, opId: sha256('edit:' + args.opId) }),
          viewer,
        );
        return reversible({ updated: true }, 'product_work_edit', {
          customerId,
          productId,
          workItemId,
          title: before.title,
          text: before.text,
          areaIds: before.areaIds,
          version: result.version,
        });
      },
      (args) => ({ kind: 'work_item', id: args.workItemId }),
    ),
    act(
      'product_work_create',
      inputs.product_work_create,
      async (caller, args, viewer) => {
        const service = getProductWorkService();
        const command = { ...args, by: { kind: 'person' as const, sub: personOf(caller) } };
        const result = await service.create(command, viewer);
        return reversible(
          result,
          'product_work_create',
          await service.inverse(command, result.id, viewer),
        );
      },
      (args) => ({ kind: 'product', id: args.productId }),
      false,
      undefined,
      (caller, raw, viewer) => {
        const input = z
          .object({
            customerId: z.uuid(),
            productId: z.uuid(),
            source: z.string(),
            request: z.uuid(),
            opId: z.string(),
          })
          .parse(raw);
        return getProductWorkService().undo({ ...input, by: personOf(caller) }, viewer);
      },
    ),
    act(
      'work_item_areas_set',
      inputs.work_item_areas_set,
      async (caller, args, viewer) => {
        const before = await rememberBefore(caller, args, () =>
          getFeatureLinkStore().getAreas(args.customerId, args.workItemId),
        );
        const result = await getProductWorkService().move(writeOf(caller, args), viewer);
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
