import type { GrantPlace, RoleGrant } from '../../../shared/core/domain/permission.js';
import { parseSiteSubject, siteSubject } from '../../../shared/core/domain/site-subject.js';
import { AccessTokenError, type AccessTokens } from '../ports/AccessTokens.port.js';
import { GrantView } from '../ports/Grants.port.js';
import type { IOrgDirectory } from '../ports/OrgDirectory.port.js';
import { accessIdentity, type PeopleStore, type Person } from '../ports/PeopleStore.port.js';
import {
  type SiteCaller,
  SiteCallerError,
  type SiteCallers,
  type SiteCredentials,
} from '../ports/SiteCallers.port.js';
import { certificateFingerprint, type Site, type SiteStore } from '../ports/SiteStore.port.js';

interface Deps {
  sites: Pick<SiteStore, 'byCertificate' | 'byId'>;
  tokens: AccessTokens;
  people: Pick<PeopleStore, 'byIdentity' | 'byIds' | 'grantsFor'>;
  directory: Pick<IOrgDirectory, 'placeOf'>;
}

function callerOf(site: Site, person: Person): SiteCaller {
  return {
    site,
    person: { id: person.id, name: person.name },
    actor: {
      kind: 'person',
      sub: siteSubject(site.id, person.id),
      personId: person.id,
      site: { id: site.id, customerId: site.customerId },
    },
  };
}

export class SiteCallerResolver implements SiteCallers {
  constructor(private readonly deps: Deps) {}

  private async unavailable<T>(reason: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof SiteCallerError) throw error;
      throw new SiteCallerError('UNAVAILABLE', reason, { cause: error });
    }
  }

  async resolve({ certificate, token }: SiteCredentials): Promise<SiteCaller> {
    if (!certificate) throw new SiteCallerError('NO_SITE', 'no_certificate');
    const site = await this.unavailable('sites', () =>
      this.deps.sites.byCertificate(certificateFingerprint(certificate)),
    );
    if (!site) throw new SiteCallerError('NO_SITE', 'unknown_certificate');
    if (!token) throw new SiteCallerError('NO_PERSON', 'no_token');
    let email: string;
    try {
      ({ email } = await this.deps.tokens.verify(token, site));
    } catch (error) {
      if (error instanceof AccessTokenError && error.code === 'INVALID_TOKEN')
        throw new SiteCallerError('NO_PERSON', error.reason);
      throw new SiteCallerError('UNAVAILABLE', 'keys', { cause: error });
    }
    const identity = accessIdentity(email);
    const person = await this.unavailable('people', () =>
      this.deps.people.byIdentity(identity.provider, identity.subject),
    );
    if (!person) throw new SiteCallerError('NO_PERSON', 'unknown_person');
    return callerOf(site, person);
  }

  async current(sub: string): Promise<SiteCaller | null> {
    const subject = parseSiteSubject(sub);
    if (!subject) return null;
    const [site, people] = await Promise.all([
      this.deps.sites.byId(subject.siteId),
      this.deps.people.byIds([subject.personId]),
    ]);
    const [person] = people;
    return site && person ? callerOf(site, person) : null;
  }

  async grantsOf(sub: string): Promise<GrantView> {
    const subject = parseSiteSubject(sub);
    if (!subject) return new GrantView([]);
    const site = await this.deps.sites.byId(subject.siteId);
    if (!site) return new GrantView([], subject.personId);
    return new GrantView(await this.cut(site, subject.personId), subject.personId);
  }

  private async cut(site: Site, personId: string): Promise<RoleGrant[]> {
    const held = await this.deps.people.grantsFor(personId);
    const whole = { kind: 'customer', id: site.customerId } as const;
    const customer = await this.deps.directory.placeOf('customer', site.customerId);
    if (!customer) return [];
    const kept: RoleGrant[] = [];
    for (const { role, place } of held) {
      if (place.kind === 'project') continue;
      const cut = await this.placeInSite(place, site.customerId, customer.clientId);
      if (cut) kept.push({ role, place: cut === 'whole' ? whole : place });
    }
    return kept;
  }

  private async placeInSite(
    place: GrantPlace,
    customerId: string,
    clientId: string | undefined,
  ): Promise<'whole' | 'same' | null> {
    switch (place.kind) {
      case 'everything': {
        return 'whole';
      }
      case 'client': {
        return place.id === clientId ? 'whole' : null;
      }
      case 'customer': {
        return place.id === customerId ? 'same' : null;
      }
      default: {
        const owner = await this.deps.directory.placeOf(place.kind, place.id);
        return owner?.customerId === customerId ? 'same' : null;
      }
    }
  }
}
