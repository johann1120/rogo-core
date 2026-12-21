import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { SiteCallers } from '../../../organization/core/ports/SiteCallers.port.js';
import { actorFromId } from '../../../shared/core/domain/actor.js';

export interface SetterAccessDeps {
  readonly callers: () => Pick<SiteCallers, 'grantsOf'>;
  readonly org: () => Pick<IOrgDirectory, 'placeOf'>;
}

export class SetterAccess {
  constructor(private readonly deps: SetterAccessDeps) {}

  async holds(by: string | null, customerId: string, productId: string): Promise<boolean> {
    if (by === null) return false;
    const actor = actorFromId(by);
    if (actor.kind !== 'person') return false;
    const place = await this.deps.org().placeOf('product', productId);
    if (place?.customerId !== customerId) return false;
    const view = await this.deps.callers().grantsOf(actor.sub);
    return view.can('work.control', { ...place, productId });
  }
}
