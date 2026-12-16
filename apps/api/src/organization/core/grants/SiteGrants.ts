import { isSiteSubject } from '../../../shared/core/domain/site-subject.js';
import type { Grants, GrantView } from '../ports/Grants.port.js';
import type { SiteCallers } from '../ports/SiteCallers.port.js';

export class SiteGrants implements Grants {
  constructor(
    private readonly inner: Grants,
    private readonly callers: Pick<SiteCallers, 'grantsOf'>,
  ) {}

  read(sub: string): Promise<GrantView> {
    return isSiteSubject(sub) ? this.callers.grantsOf(sub) : this.inner.read(sub);
  }
}
