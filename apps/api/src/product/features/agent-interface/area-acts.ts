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
      'Tie a product area to a functional area of one of the product’s selected repositories: an existing one (`mapping`) or a new one (`newFunctionalArea`). `baseVersion` is the version you read; a newer one is refused.',
      inputs.area_align,
      (caller, args) => getAreaService().align({ ...writeOf(caller, args), id: args.areaId }),
      (args) => ({ kind: 'area', id: args.areaId }),
    ),
    act(
      'area_create',
      'Add an area to a product, at the top or under `parentId`. Give `mapping` for the functional area it stands for, or `newFunctionalArea` to add one to the repository’s list. product_tree shows the areas there are.',
      inputs.area_create,
      (caller, args) => getAreaService().create(writeOf(caller, args)),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'area_rename',
      'Rename a product area. `baseVersion` is the version you read; a newer one is refused.',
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
      { alone: true },
    ),
    act(
      'area_reparent',
      'Move a product area under another area, or to the top with `parentId` null. The areas under it move with it. `baseVersion` is the version you read; a newer one is refused.',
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
      { alone: true },
    ),
    act(
      'area_archive',
      'Archive a product area (`archived` true) or bring it back (false). Nothing in it is deleted. `baseVersion` is the version you read; a newer one is refused.',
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
      { alone: true, replayReceipt: 'area.archive' },
    ),
    act(
      'area_delete',
      'Delete a product area. Refused while it has areas under it or work linked to it: move those first, or archive it instead. `baseVersion` is the version you read; a newer one is refused.',
      inputs.area_delete,
      (caller, args, viewer) =>
        getAreaService().delete({ ...writeOf(caller, args), id: args.areaId }, viewer),
      (args) => ({ kind: 'area', id: args.areaId }),
      { replayReceipt: 'area.delete' },
    ),
    act(
      'product_repositories_select',
      'Set which repositories a product’s areas can be tied to. The list replaces the one there is, so name every repository to keep.',
      inputs.product_repositories_select,
      (caller, args) => getAreaService().repositories(writeOf(caller, args)),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'product_work_edit',
      'Change a request made from a customer’s site: its title, its text and its areas, all three as they should be afterwards. `version` is the one you read.',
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
      'File one request on a product: a project, its areas (`areaIds`, from product_work_area_options), the text in `draft`, and the ids of uploaded files in `keepAttachmentIds`. `parts` splits it over several projects, with the order between them.',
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
      {
        inverse: (caller, raw, viewer) => {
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
      },
    ),
    act(
      'work_item_areas_set',
      'Set the product areas a work item belongs to. The list replaces the one there is, so name every area to keep. `baseVersion` is the version you read; a newer one is refused.',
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
      { alone: true, replayReceipt: 'product.work.areas' },
    ),
  ];
}
