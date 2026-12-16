import type { GrantPlace, Role, RoleGrant } from '../../../../shared/core/domain/permission.js';
import { type Grants, GrantView } from '../Grants.port.js';

export class FakeGrants implements Grants {
  private readonly held = new Map<string, RoleGrant[]>();
  private failing: Error | null = null;
  readonly asked: { sub: string }[] = [];

  grant(sub: string, role: Role, where: string | GrantPlace): this {
    let place: GrantPlace;
    if (typeof where === 'string')
      place = where === '*' ? { kind: 'everything' } : { kind: 'customer', id: where };
    else place = where;
    this.held.set(sub, [...(this.held.get(sub) ?? []), { role, place }]);
    return this;
  }

  revokeAll(sub: string): void {
    this.held.delete(sub);
  }

  // Every read throws until `recover()`: the grants store unreachable.
  failWith(error: Error = new Error('grants store unreachable')): void {
    this.failing = error;
  }

  recover(): void {
    this.failing = null;
  }

  async read(sub: string): Promise<GrantView> {
    this.asked.push({ sub });
    if (this.failing) throw this.failing;
    return new GrantView(this.held.get(sub) ?? []);
  }
}
