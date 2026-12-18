import { type GrantPlace, isRole, type Role } from '../../../shared/core/domain/permission.js';
import { isSiteSubject } from '../../../shared/core/domain/site-subject.js';
import { isMachineSubject } from './Actors.port.js';

export interface Identity {
  provider: string;
  subject: string;
}

export interface Person {
  id: string;
  name: string;
  identities: Identity[];
}

export interface PersonGrant {
  id: string;
  personId: string;
  role: Role;
  place: GrantPlace;
}

export interface PeopleStore {
  create(input: Omit<Person, 'id'>): Promise<Person>;
  byIdentity(provider: string, subject: string): Promise<Person | null>;
  byIds(personIds: readonly string[]): Promise<Person[]>;
  addIdentity(personId: string, identity: Identity): Promise<Person>;
  replaceIdentity(personId: string, from: Identity, to: Identity): Promise<Person>;
  grantsFor(personId: string): Promise<PersonGrant[]>;
  grantsAt(places: readonly Exclude<GrantPlace, { kind: 'everything' }>[]): Promise<PersonGrant[]>;
  give(personId: string, role: Role, place: GrantPlace): Promise<PersonGrant>;
  remove(grantId: string): Promise<PersonGrant | null>;
  bootstrap(subjects: readonly string[]): Promise<void>;
}

export const ACCESS_PROVIDER = 'cloudflare';

export function normalizeIdentity({ provider, subject }: Identity): Identity {
  return provider === ACCESS_PROVIDER
    ? { provider, subject: subject.trim().toLowerCase() }
    : { provider, subject };
}

export function accessIdentity(email: string): Identity {
  return normalizeIdentity({ provider: ACCESS_PROVIDER, subject: email });
}

export function validateIdentity(identity: Identity): Identity {
  const { provider, subject } = normalizeIdentity(identity);
  if (
    !provider.trim() ||
    !subject.trim() ||
    isSiteSubject(subject) ||
    (provider === 'auth0' && isMachineSubject(subject)) ||
    (provider === ACCESS_PROVIDER && !/^[^@\s]+@[^@\s]+$/.test(subject))
  ) {
    throw new PeopleStoreError('INVALID_PERSON');
  }
  return { provider, subject };
}

export function resolveIdentity(
  people: Pick<PeopleStore, 'byIdentity'>,
  sub: string,
): Promise<Person | null> {
  return people.byIdentity('auth0', sub);
}

export class PeopleStoreError extends Error {
  constructor(
    readonly code:
      | 'DUPLICATE_IDENTITY'
      | 'DUPLICATE_GRANT'
      | 'INVALID_GRANT'
      | 'UNKNOWN_PERSON'
      | 'UNKNOWN_IDENTITY'
      | 'INVALID_PERSON',
  ) {
    super(code);
  }
}

export function validatePerson({ name, identities }: Omit<Person, 'id'>): Omit<Person, 'id'> {
  if (!name.trim() || identities.length === 0) throw new PeopleStoreError('INVALID_PERSON');
  const seen = new Set<string>();
  const valid = identities.map((identity) => {
    const { provider, subject } = validateIdentity(identity);
    const key = JSON.stringify([provider, subject]);
    if (seen.has(key)) throw new PeopleStoreError('DUPLICATE_IDENTITY');
    seen.add(key);
    return { provider, subject };
  });
  return { name, identities: valid };
}

export function validateGrant(role: string, place: GrantPlace): asserts role is Role {
  if (
    !isRole(role) ||
    role === 'admin' ||
    (role === 'super_admin') !== (place.kind === 'everything')
  ) {
    throw new PeopleStoreError('INVALID_GRANT');
  }
  if (place.kind === 'everything') {
    if ('id' in place) throw new PeopleStoreError('INVALID_GRANT');
    return;
  }
  if (
    !['client', 'customer', 'product', 'project'].includes(place.kind) ||
    !place.id.trim() ||
    place.id === '*'
  ) {
    throw new PeopleStoreError('INVALID_GRANT');
  }
}

export function bootstrapPeople(subjects: readonly string[]): Omit<Person, 'id'>[] {
  return [...new Set(subjects)].map((subject) => {
    const input = { name: subject, identities: [{ provider: 'auth0', subject }] };
    validatePerson(input);
    return input;
  });
}

let store: PeopleStore | undefined;

export function registerPeopleStore(impl: PeopleStore): void {
  store = impl;
}

export function getPeopleStore(): PeopleStore {
  if (!store) throw new Error('PeopleStore not wired');
  return store;
}

export function resetPeopleStore(): void {
  store = undefined;
}

export function validateSiteGrant(person: Person | undefined, place: GrantPlace) {
  if (
    place.kind === 'project' &&
    person?.identities.every((identity) => identity.provider === ACCESS_PROVIDER)
  )
    throw new PeopleStoreError('INVALID_GRANT');
}
