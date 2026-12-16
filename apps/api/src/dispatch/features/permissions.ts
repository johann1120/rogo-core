// "These may run together" (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4):
// a permission as the routes and the agent interface answer it. What a grant checks, and the
// grant and the revoke themselves, are the Dispatcher's (`core/permissions.ts`,
// `DispatchService.grant` / `revoke`).

import type { DispatchPermission } from '@rogo/api-schemas';
import type { StoredPermission } from '../core/ports/DispatchStore.port.js';

export function permissionWire(permission: StoredPermission): DispatchPermission {
  return {
    id: permission.id,
    customerId: permission.customerId,
    repositoryId: permission.repositoryId,
    earlierChangeRequestId: permission.earlierChangeRequestId,
    laterChangeRequestId: permission.laterChangeRequestId,
    declaredAtGrant: [...permission.declaredAtGrant],
    grantedBy: permission.grantedBy,
    grantedAt: permission.grantedAt.toISOString(),
  };
}
