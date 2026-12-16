import { AsyncLocalStorage } from 'node:async_hooks';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { type AccessView, withPlaces } from '../../../shared/core/domain/access-scope.js';
import {
  covers,
  type GrantPlace,
  type Permission,
  type Place,
  type RoleGrant,
  roleHolds,
} from '../../../shared/core/domain/permission.js';
import { getOrgDirectory } from './OrgDirectory.port.js';

export interface Grants {
  read(sub: string): Promise<GrantView>;
}

export class GrantView implements AccessView {
  constructor(
    private readonly grants: readonly RoleGrant[],
    readonly personId?: string,
  ) {}

  placesWith(permission: Permission): readonly GrantPlace[] {
    return this.grants.filter((g) => roleHolds(g.role, permission)).map((g) => g.place);
  }

  async can(permission: Permission, place: Place | 'everything'): Promise<boolean> {
    const held = this.placesWith(permission);
    if (held.some((grant) => covers(grant, place))) return true;
    if (
      place === 'everything' ||
      place.clientId !== undefined ||
      !held.some((g) => g.kind === 'client')
    )
      return false;
    const customer = await getOrgDirectory().placeOf('customer', place.customerId);
    return customer !== null && held.some((grant) => covers(grant, customer));
  }
}

export function recordDecision<S extends 200 | 403 | 404 | 503>(
  status: S,
  personId?: string,
  permission?: Permission,
): S {
  if (status !== 200)
    emitAudit({
      type: 'access.refused',
      subject: {},
      payload: { status, ...(personId && { personId }), ...(permission && { permission }) },
    });
  return status;
}

export { type AccessTarget, decisionFor } from '../../../shared/core/domain/access-scope.js';

const current = new AsyncLocalStorage<{ sub: string; view: GrantView; active: boolean }>();
export function withGrantView<T>(sub: string, view: GrantView, run: () => Promise<T>): Promise<T> {
  const frame = { sub, view, active: true };
  return current.run(frame, async () => {
    try {
      return await withPlaces(view, run);
    } finally {
      frame.active = false;
    }
  });
}

export function readGrants(sub: string): Promise<GrantView> {
  const frame = current.getStore();
  if (frame?.active && frame.sub === sub) return Promise.resolve(frame.view);
  return getGrants().read(sub);
}

let _impl: Grants | undefined;

export function registerGrants(impl: Grants): void {
  _impl = impl;
}

export function getGrants(): Grants {
  if (!_impl) {
    throw new Error('Grants not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

// The registered one, or none (a spec that wires no grants): `ConversationAccess`'s fallback then
// answers as `EveryoneGrants` does — today's parity.
export function findGrants(): Grants | undefined {
  return _impl;
}

export function resetGrants(): void {
  _impl = undefined;
}
