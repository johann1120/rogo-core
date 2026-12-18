import { PRODUCT_AREA_SYNC_DEPTH } from '../../../platform/core/domain/settings/product-subjects.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import type { PersonGrant } from '../ports/PeopleStore.port.js';
import { getSiteStore, type Site, type SiteInput } from '../ports/SiteStore.port.js';
import { getSitePeople, type Invite, type Invited, SitePeopleError } from './site-people.js';

function changed(type: 'site.added' | 'site.removed', by: string, site: Site) {
  emitAudit({ type, subject: {}, payload: { by, siteId: site.id, customerId: site.customerId } });
}

function granted(type: 'grant.given' | 'grant.removed', by: string, grant: PersonGrant) {
  const { id, personId, role, place } = grant;
  if (role === 'admin' || place.kind === 'everything') return;
  emitAudit({
    type,
    subject: {},
    payload: { by, personId, grantId: id, role, placeKind: place.kind, placeId: place.id },
  });
}

export async function registerSite(input: SiteInput, by: string): Promise<Site> {
  const site = await getSiteStore().add(input);
  try {
    await getSettings().set(
      PRODUCT_AREA_SYNC_DEPTH.key,
      { level: 'customer', id: site.customerId },
      0,
      by,
    );
  } catch (error) {
    await getSiteStore().remove(site.id);
    throw error;
  }
  changed('site.added', by, site);
  return site;
}

export async function removeSite(siteId: string, by: string): Promise<Site> {
  const site = await getSiteStore().remove(siteId);
  if (!site) throw new SitePeopleError('NOT_FOUND');
  changed('site.removed', by, site);
  return site;
}

export async function inviteSitePerson(input: Invite, by: string): Promise<Invited> {
  const invited = await getSitePeople().invite(input);
  if (invited.given) granted('grant.given', by, invited.grant);
  return invited;
}

export async function removeSitePerson(siteId: string, personId: string, by: string) {
  await getSitePeople().remove(siteId, personId, (grant) => {
    granted('grant.removed', by, grant);
  });
}

export function changeSitePersonEmail(siteId: string, personId: string, email: string) {
  return getSitePeople().changeEmail(siteId, personId, email);
}
