import type { AccessView } from '../../../shared/core/domain/access-scope.js';
import type { ActorSite, PersonActor } from '../../../shared/core/domain/actor.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import { resolveSitePlace } from '../grants/site-place.js';
import type { GrantView } from './Grants.port.js';
import { getOrgDirectory } from './OrgDirectory.port.js';
import type { Person } from './PeopleStore.port.js';
import type { Site } from './SiteStore.port.js';

export interface SiteCredentials {
  certificate: string | null;
  token: string | null;
}

export interface SiteCaller {
  site: Site;
  person: Pick<Person, 'id' | 'name'>;
  actor: PersonActor & { personId: string; site: { id: string; customerId: string } };
}

export class SiteCallerError extends Error {
  constructor(
    readonly code: 'NO_SITE' | 'NO_PERSON' | 'UNAVAILABLE',
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(code, options);
  }
}

export interface SiteCallers {
  resolve(credentials: SiteCredentials): Promise<SiteCaller>;
  grantsOf(sub: string): Promise<GrantView>;
  current(sub: string): Promise<SiteCaller | null>;
}

let _impl: SiteCallers | undefined;

export function registerSiteCallers(impl: SiteCallers): void {
  _impl = impl;
}

export function getSiteCallers(): SiteCallers {
  if (!_impl) throw new Error('SiteCallers not wired');
  return _impl;
}

export function findSiteCallers(): SiteCallers | undefined {
  return _impl;
}

export function resetSiteCallers(): void {
  _impl = undefined;
}

export function siteProductAccess(
  view: AccessView,
  site: ActorSite,
  productId: string,
  permission: Permission,
) {
  return resolveSitePlace(
    view,
    site,
    { productId, project: undefined },
    permission,
    getOrgDirectory(),
  );
}
