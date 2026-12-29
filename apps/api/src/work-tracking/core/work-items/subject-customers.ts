// The work items a tool call names, to their customer (_plans/mvp-rework/
// 12-authorize-by-permissions.md, B2): `WorkItemStore.ownerOf`, the read a link to a work item
// already switches the tenant by. `id` is a work item in every tool that names it bare
// (`explain_work_item`, `work_chain`, `similar_work`). Registered on `SubjectCustomers` from the
// composition root.

import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Place } from '../../../shared/core/domain/permission.js';
import { getWorkItemProposals } from '../ports/WorkItemProposals.port.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';

async function placeOfWorkItem(workItemId: string): Promise<Place | null> {
  const owner = await getWorkItemStore().ownerOf(workItemId);
  if (!owner) return null;
  const [projectId, ...more] = owner.projectIds;
  if (projectId === undefined || more.length > 0) return { customerId: owner.customerId };
  const place = await getOrgDirectory().placeOf('project', projectId);
  return place?.customerId === owner.customerId ? place : null;
}

export function workItemSubjectResolvers() {
  return {
    workItemId: placeOfWorkItem,
    workProposalId: async (id: string) => {
      const customerId = await getWorkItemProposals().customerOf(id);
      return customerId ? { customerId } : null;
    },
    afterWorkItemId: placeOfWorkItem,
    toWorkItemId: placeOfWorkItem,
    duplicateOfId: placeOfWorkItem,
    id: placeOfWorkItem,
  };
}
