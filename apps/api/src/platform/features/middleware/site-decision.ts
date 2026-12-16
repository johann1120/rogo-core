import type { Request } from 'express';
import { resolveSitePlace, type SitePlace } from '../../../organization/core/grants/site-place.js';
import type { GrantView } from '../../../organization/core/ports/Grants.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import { actorOf } from './actor.js';

interface Carrier {
  sitePlace?: SitePlace;
}

export async function siteDecision(
  view: GrantView,
  at: 'sitePerson' | 'sitePlace',
  permission: Permission,
  req: Request,
): Promise<200 | 403 | 404> {
  const actor = actorOf(req);
  if (actor.kind !== 'person' || !actor.site) return 404;
  if (at === 'sitePerson') return 200;
  const answer = await resolveSitePlace(
    view,
    actor.site,
    { productId: req.params['productId'], project: req.query['project'] },
    permission,
    getOrgDirectory(),
  );
  if (answer.status === 200) (req as Carrier).sitePlace = answer.place;
  return answer.status;
}

export function sitePlaceOf(req: Request): SitePlace {
  const place = (req as Carrier).sitePlace;
  if (!place) throw new Error('sitePlaceOf: the route is not declared at a site place');
  return place;
}
