import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getOrgWrites } from '../../../organization/core/ports/OrgWrites.port.js';
import { productChange } from '../../core/activity/changed.js';
import { captureIdea } from '../../core/capture/capture.js';
import { getIdeaService } from '../../core/ideas/IdeaService.js';
import { ProductError } from '../../core/subjects/errors.js';
import { act, personOf, rememberBefore, reversible, writeOf } from './common.js';

export function recordActs() {
  return [
    act(
      'project_create',
      inputs.project_create,
      (_caller, args) => productChange(args.customerId, getOrgWrites().createProject(args)),
      (args) => ({ kind: 'product', id: args.productId }),
    ),
    act(
      'project_rename',
      inputs.project_rename,
      async (caller, args) => {
        const before = await rememberBefore(caller, args, async () => {
          const products = await getOrgDirectory().products(args.customerId);
          return products.flatMap((p) => p.projects).find((p) => p.id === args.projectId) ?? null;
        });
        if (before === null) throw new ProductError('NOT_FOUND', 'Project not found');
        const result = await productChange(args.customerId, getOrgWrites().renameProject(args));
        return reversible(result, 'project_rename', {
          customerId: args.customerId,
          projectId: args.projectId,
          name: before.name,
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'project', id: args.projectId }),
      true,
    ),
    act(
      'idea_capture',
      inputs.idea_capture,
      async (caller, args, viewer) => {
        const result = await captureIdea(writeOf(caller, args), viewer);
        return reversible(result, 'idea_delete', {
          customerId: args.customerId,
          ideaId: result.id,
          baseVersion: result.version,
        });
      },
      (args) => ({ kind: 'project', id: args.projectId }),
      true,
    ),
    act(
      'idea_edit',
      inputs.idea_edit,
      async (caller, args, viewer) => {
        const before = await rememberBefore(caller, args, () =>
          getIdeaService().get(args.customerId, args.ideaId),
        );
        const result = await getIdeaService().update(
          {
            customerId: args.customerId,
            opId: args.opId,
            by: personOf(caller),
            id: args.ideaId,
            baseVersion: args.baseVersion,
            ...(args.title === undefined ? {} : { title: args.title }),
            ...(args.toProjectId === undefined ? {} : { projectId: args.toProjectId }),
          },
          viewer,
        );
        return reversible(result, 'idea_edit', {
          customerId: args.customerId,
          ideaId: args.ideaId,
          baseVersion: result.version,
          title: before.title,
          toProjectId: before.projectId,
        });
      },
      (args) => ({ kind: 'idea', id: args.ideaId }),
      true,
    ),
    act(
      'idea_delete',
      inputs.idea_delete,
      (caller, args, viewer) =>
        getIdeaService().delete({ ...writeOf(caller, args), id: args.ideaId }, viewer),
      (args) => ({ kind: 'idea', id: args.ideaId }),
      false,
      'idea.delete',
    ),
    act(
      'idea_convert',
      inputs.idea_convert,
      (caller, args) => getIdeaService().convert({ ...writeOf(caller, args), id: args.ideaId }),
      (args) => ({ kind: 'idea', id: args.ideaId }),
    ),
  ];
}
