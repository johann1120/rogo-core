import type { WorkItemInput } from '@rogo/api-schemas';

import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { filesNamedBy } from '../../../work-tracking/core/ports/Attachments.port.js';
import { ProductError } from '../subjects/errors.js';
import { getProductWorkService } from './ProductWorkService.js';

export interface ProposedWork {
  customerId: string;
  projectId: string;
  draft: WorkItemInput;
  opId: string;
  by: string;
}

export async function fileProposedWork(
  input: ProposedWork,
  viewer: Viewer,
): Promise<{ id: string; displayNumber: string }> {
  const products = await getOrgDirectory().products(input.customerId);
  const product = products.find((entry) =>
    entry.projects.some((project) => project.id === input.projectId),
  );
  if (product === undefined) {
    throw new ProductError('NOT_FOUND', 'The project is in none of the customer’s products');
  }
  const item = await getProductWorkService().create(
    {
      customerId: input.customerId,
      productId: product.id,
      projectId: input.projectId,
      draft: input.draft,
      areaIds: [],
      keepAttachmentIds: filesNamedBy(input.draft),
      opId: input.opId,
      by: { kind: 'person', sub: input.by },
    },
    viewer,
  );
  return { id: item.id, displayNumber: item.displayNumber };
}
