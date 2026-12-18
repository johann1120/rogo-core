import { randomUUID } from 'node:crypto';
import type { GrantPlace, Role } from '../../../../shared/core/domain/permission.js';
import {
  bootstrapPeople,
  type Identity,
  normalizeIdentity,
  type PeopleStore,
  PeopleStoreError,
  type Person,
  type PersonGrant,
  validateGrant,
  validateIdentity,
  validatePerson,
  validateSiteGrant,
} from '../PeopleStore.port.js';

function samePlace(left: GrantPlace, right: GrantPlace): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'everything' || (right.kind !== 'everything' && left.id === right.id))
  );
}

export class FakePeopleStore implements PeopleStore {
  private readonly people = new Map<string, Person>();
  private readonly active = new Map<string, PersonGrant>();
  private hadOperator = false;

  constructor(private readonly places?: readonly GrantPlace[]) {}

  private match(provider: string, subject: string) {
    return [...this.people.values()].find((person) =>
      person.identities.some(
        (identity) => identity.provider === provider && identity.subject === subject,
      ),
    );
  }

  async byIdentity(provider: string, subject: string): Promise<Person | null> {
    const wanted = normalizeIdentity({ provider, subject });
    return structuredClone(this.match(wanted.provider, wanted.subject) ?? null);
  }

  async byIds(personIds: readonly string[]): Promise<Person[]> {
    return structuredClone(
      [...new Set(personIds)].flatMap((id) => {
        const person = this.people.get(id);
        return person ? [person] : [];
      }),
    );
  }

  async addIdentity(personId: string, identity: Identity): Promise<Person> {
    const added = validateIdentity(identity);
    const person = this.people.get(personId);
    if (!person) throw new PeopleStoreError('UNKNOWN_PERSON');
    if (this.match(added.provider, added.subject)) throw new PeopleStoreError('DUPLICATE_IDENTITY');
    person.identities.push(added);
    return structuredClone(person);
  }

  async replaceIdentity(personId: string, from: Identity, to: Identity): Promise<Person> {
    const next = validateIdentity(to);
    const old = normalizeIdentity(from);
    const person = this.people.get(personId);
    if (!person) throw new PeopleStoreError('UNKNOWN_PERSON');
    const index = person.identities.findIndex(
      (held) => held.provider === old.provider && held.subject === old.subject,
    );
    if (index === -1) throw new PeopleStoreError('UNKNOWN_IDENTITY');
    const same = old.provider === next.provider && old.subject === next.subject;
    if (!same && this.match(next.provider, next.subject))
      throw new PeopleStoreError('DUPLICATE_IDENTITY');
    person.identities.splice(index, 1, next);
    return structuredClone(person);
  }

  private addPerson(raw: Omit<Person, 'id'>): Person {
    const input = validatePerson(raw);
    if (input.identities.some(({ provider, subject }) => this.match(provider, subject))) {
      throw new PeopleStoreError('DUPLICATE_IDENTITY');
    }
    const person = {
      id: randomUUID(),
      name: input.name,
      identities: structuredClone(input.identities),
    };
    this.people.set(person.id, person);
    return person;
  }

  async create(input: Omit<Person, 'id'>): Promise<Person> {
    return structuredClone(this.addPerson(input));
  }

  async grantsAt(
    places: readonly Exclude<GrantPlace, { kind: 'everything' }>[],
  ): Promise<PersonGrant[]> {
    const keys = new Set(places.map((place) => `${place.kind}:${place.id}`));
    return structuredClone(
      [...this.active.values()].filter(
        (grant) =>
          grant.place.kind !== 'everything' && keys.has(`${grant.place.kind}:${grant.place.id}`),
      ),
    );
  }

  async grantsFor(personId: string): Promise<PersonGrant[]> {
    return structuredClone(
      [...this.active.values()].filter((grant) => grant.personId === personId),
    );
  }

  private addGrant(personId: string, role: Role, place: GrantPlace): PersonGrant {
    validateGrant(role, place);
    validateSiteGrant(this.people.get(personId), place);
    if (!this.people.has(personId)) throw new PeopleStoreError('UNKNOWN_PERSON');
    if (
      place.kind !== 'everything' &&
      this.places &&
      !this.places.some((p) => samePlace(p, place))
    ) {
      throw new PeopleStoreError('INVALID_GRANT');
    }
    for (const held of this.active.values()) {
      if (held.personId === personId && held.role === role && samePlace(held.place, place)) {
        throw new PeopleStoreError('DUPLICATE_GRANT');
      }
    }
    const grant = { id: randomUUID(), personId, role, place: structuredClone(place) };
    this.active.set(grant.id, grant);
    if (role === 'super_admin') this.hadOperator = true;
    return grant;
  }

  async give(personId: string, role: Role, place: GrantPlace): Promise<PersonGrant> {
    return structuredClone(this.addGrant(personId, role, place));
  }

  async remove(grantId: string): Promise<PersonGrant | null> {
    const grant = this.active.get(grantId);
    this.active.delete(grantId);
    return grant ?? null;
  }

  async bootstrap(subjects: readonly string[]): Promise<void> {
    if (this.hadOperator) return;
    const granted = new Set<string>();
    for (const input of bootstrapPeople(subjects)) {
      const person = this.match('auth0', input.name) ?? this.addPerson(input);
      if (!granted.has(person.id)) this.addGrant(person.id, 'super_admin', { kind: 'everything' });
      granted.add(person.id);
    }
  }
}
