import type { GrantPlace } from '../../../shared/core/domain/permission.js';
import type { AccessAllowList } from '../ports/AccessAllowList.port.js';
import type { IOrgDirectory } from '../ports/OrgDirectory.port.js';
import {
  ACCESS_PROVIDER,
  accessIdentity,
  type PeopleStore,
  PeopleStoreError,
  type Person,
  type PersonGrant,
} from '../ports/PeopleStore.port.js';
import type { Site, SiteStore } from '../ports/SiteStore.port.js';

export const SITE_ROLES = ['viewer', 'requester', 'product_owner'] as const;
export type SiteRole = (typeof SITE_ROLES)[number];
export type SitePlaceInput = Exclude<GrantPlace, { kind: 'everything' | 'client' }>;

export class SitePeopleError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'INVALID_PLACE' | 'EMAIL_TAKEN' | 'NO_EMAIL') {
    super(code);
  }
}

interface Deps {
  sites: Pick<SiteStore, 'byId' | 'ofCustomers'>;
  people: PeopleStore;
  allowList: AccessAllowList;
  directory: Pick<IOrgDirectory, 'placeOf' | 'products'>;
}

export interface Invite {
  siteId: string;
  email: string;
  name: string;
  role: SiteRole;
  place: SitePlaceInput;
}

export interface SitePerson {
  id: string;
  name: string;
  emails: string[];
  grants: Pick<PersonGrant, 'id' | 'role' | 'place'>[];
}

export interface Invited {
  person: Pick<Person, 'id' | 'name'>;
  grant: PersonGrant;
  given: boolean;
  link: string;
}

function samePlace(left: GrantPlace, right: GrantPlace): boolean {
  return (
    left.kind === right.kind &&
    left.kind !== 'everything' &&
    right.kind !== 'everything' &&
    left.id === right.id
  );
}

export class SitePeople {
  constructor(private readonly deps: Deps) {}

  private async site(siteId: string): Promise<Site> {
    const site = await this.deps.sites.byId(siteId);
    if (!site) throw new SitePeopleError('NOT_FOUND');
    return site;
  }

  private async person(personId: string): Promise<Person> {
    const [person] = await this.deps.people.byIds([personId]);
    if (!person) throw new SitePeopleError('NOT_FOUND');
    return person;
  }

  private async customerOf(place: GrantPlace): Promise<string | null> {
    if (place.kind === 'everything' || place.kind === 'client') return null;
    const found = await this.deps.directory.placeOf(place.kind, place.id);
    return found?.customerId ?? null;
  }

  private emails(person: Person): string[] {
    return person.identities
      .filter((identity) => identity.provider === ACCESS_PROVIDER)
      .map((identity) => identity.subject);
  }

  private async enrol(email: string, name: string): Promise<Person> {
    const identity = accessIdentity(email);
    const known = await this.deps.people.byIdentity(identity.provider, identity.subject);
    if (known) return known;
    try {
      return await this.deps.people.create({ name, identities: [identity] });
    } catch (error) {
      if (!(error instanceof PeopleStoreError) || error.code !== 'DUPLICATE_IDENTITY') throw error;
      const raced = await this.deps.people.byIdentity(identity.provider, identity.subject);
      if (!raced) throw error;
      return raced;
    }
  }

  private async grant(
    personId: string,
    role: SiteRole,
    place: SitePlaceInput,
  ): Promise<{ grant: PersonGrant; given: boolean }> {
    const held = async () => {
      const grants = await this.deps.people.grantsFor(personId);
      return grants.find((grant) => grant.role === role && samePlace(grant.place, place));
    };
    const existing = await held();
    if (existing) return { grant: existing, given: false };
    try {
      return { grant: await this.deps.people.give(personId, role, place), given: true };
    } catch (error) {
      if (!(error instanceof PeopleStoreError) || error.code !== 'DUPLICATE_GRANT') throw error;
      const raced = await held();
      if (!raced) throw error;
      return { grant: raced, given: false };
    }
  }

  async invite(input: Invite): Promise<Invited> {
    const site = await this.site(input.siteId);
    if (input.place.kind !== 'product' || (await this.customerOf(input.place)) !== site.customerId)
      throw new SitePeopleError('INVALID_PLACE');
    await this.deps.allowList.add(site, input.email);
    const person = await this.enrol(input.email, input.name);
    const { grant, given } = await this.grant(person.id, input.role, input.place);
    return { person: { id: person.id, name: person.name }, grant, given, link: site.link };
  }

  async list(siteId: string): Promise<SitePerson[]> {
    const site = await this.site(siteId);
    const products = await this.deps.directory.products(site.customerId);
    const places = [
      { kind: 'customer' as const, id: site.customerId },
      ...products.flatMap((product) => [
        { kind: 'product' as const, id: product.id },
        ...product.projects.map((project) => ({ kind: 'project' as const, id: project.id })),
      ]),
    ];
    const grants = await this.deps.people.grantsAt(places);
    const people = await this.deps.people.byIds([...new Set(grants.map((g) => g.personId))]);
    return people.map((person) => ({
      id: person.id,
      name: person.name,
      emails: this.emails(person),
      grants: grants
        .filter((grant) => grant.personId === person.id)
        .map(({ id, role, place }) => ({ id, role, place })),
    }));
  }

  async remove(
    siteId: string,
    personId: string,
    removed: (grant: PersonGrant) => void,
  ): Promise<void> {
    const site = await this.site(siteId);
    const person = await this.person(personId);
    const emails = this.emails(person);
    for (const email of emails) await this.deps.allowList.remove(site, email);
    for (const grant of await this.deps.people.grantsFor(personId)) {
      if ((await this.customerOf(grant.place)) !== site.customerId) continue;
      const gone = await this.deps.people.remove(grant.id);
      if (gone) removed(gone);
    }
    for (const email of emails) await this.deps.allowList.revokeSessions(site, email);
  }

  private async sitesOf(personId: string, first: Site): Promise<Site[]> {
    const customers = new Set<string>([first.customerId]);
    for (const grant of await this.deps.people.grantsFor(personId)) {
      const customerId = await this.customerOf(grant.place);
      if (customerId) customers.add(customerId);
    }
    const sites = await this.deps.sites.ofCustomers([...customers]);
    return sites.some((site) => site.id === first.id) ? sites : [first, ...sites];
  }

  async changeEmail(siteId: string, personId: string, email: string): Promise<Person> {
    const site = await this.site(siteId);
    const person = await this.person(personId);
    const next = accessIdentity(email);
    const owner = await this.deps.people.byIdentity(next.provider, next.subject);
    if (owner && owner.id !== personId) throw new SitePeopleError('EMAIL_TAKEN');
    const old = this.emails(person).find((held) => held !== next.subject);
    if (!owner && !old) throw new SitePeopleError('NO_EMAIL');
    const sites = await this.sitesOf(personId, site);
    for (const each of sites) await this.deps.allowList.add(each, next.subject);
    if (owner || !old) return person;
    for (const each of sites) await this.deps.allowList.remove(each, old);
    await this.deps.allowList.revokeSessions(site, old);
    return this.deps.people.replaceIdentity(personId, accessIdentity(old), next);
  }
}

let _impl: SitePeople | undefined;

export function registerSitePeople(impl: SitePeople): void {
  _impl = impl;
}

export function getSitePeople(): SitePeople {
  if (!_impl) throw new Error('SitePeople not wired');
  return _impl;
}

export function resetSitePeople(): void {
  _impl = undefined;
}
