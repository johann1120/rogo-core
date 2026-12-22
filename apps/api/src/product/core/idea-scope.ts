import { getOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';

export async function readableProjects(customerId: string, viewer: Viewer) {
  const places = viewer.restrictedTo();
  if (!places) return;
  const scope = await getOrgDirectory().visibleIds(places, customerId);
  return scope.customerIds.includes(customerId)
    ? undefined
    : scope.projects.map((project) => project.id);
}
