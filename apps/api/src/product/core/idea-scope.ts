import { getOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import { currentPlaces } from '../../shared/core/domain/access-scope.js';

export async function readableProjects(customerId: string) {
  const places = currentPlaces();
  if (!places) return;
  const scope = await getOrgDirectory().visibleIds(places, customerId);
  return scope.customerIds.includes(customerId)
    ? undefined
    : scope.projects.map((project) => project.id);
}
