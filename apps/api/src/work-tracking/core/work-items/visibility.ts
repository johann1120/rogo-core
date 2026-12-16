import {
  getOrgDirectory,
  type VisibleOrgIds,
} from '../../../organization/core/ports/OrgDirectory.port.js';
import { currentPlaces } from '../../../shared/core/domain/access-scope.js';

export async function workVisibility(customerId?: string): Promise<VisibleOrgIds | undefined> {
  const places = currentPlaces();
  if (places === undefined) return undefined;
  if (places.length === 0) return { customerIds: [], projects: [], repositoryIds: [] };
  return getOrgDirectory().visibleIds(places, customerId);
}

export function visibleWork(
  scope: VisibleOrgIds | undefined,
  item: { customerId: string; projectIds: readonly string[] },
): boolean {
  if (!scope) return true;
  if (item.projectIds.length !== 1 && !scope.customerIds.includes(item.customerId)) return false;
  return item.projectIds.every((id) =>
    scope.projects.some((p) => p.id === id && p.customerId === item.customerId),
  );
}

export function visibleReferences<
  T extends { initiativeId?: string | null; duplicateOfId: string | null },
>(item: T, allowed: (id: string) => boolean): T {
  const { initiativeId, duplicateOfId } = item;
  return {
    ...item,
    ...(initiativeId != null && !allowed(initiativeId) && { initiativeId: null }),
    ...(duplicateOfId !== null && !allowed(duplicateOfId) && { duplicateOfId: null }),
  };
}
