import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import type {
  AuthorPeople,
  AuthorPerson,
} from '../../../work-tracking/core/ports/AuthorPeople.port.js';
import { type PeopleStore, type Person, resolveIdentity } from '../ports/PeopleStore.port.js';

function ownName(person: Person): string | null {
  return person.identities.some((identity) => identity.subject === person.name)
    ? null
    : person.name;
}

export class StoredAuthorPeople implements AuthorPeople {
  constructor(private readonly people: Pick<PeopleStore, 'byIdentity' | 'byIds'>) {}

  async find(subjects: readonly string[]): Promise<Map<string, AuthorPerson>> {
    const found = new Map<string, AuthorPerson>();
    const sitePeople = new Map<string, string>();
    for (const subject of subjects) {
      const site = parseSiteSubject(subject);
      if (site) sitePeople.set(subject, site.personId);
    }
    const people = await this.people.byIds([...new Set(sitePeople.values())]);
    const byId = new Map(people.map((person) => [person.id, person]));
    for (const subject of subjects) {
      const personId = sitePeople.get(subject);
      const person =
        personId === undefined ? await resolveIdentity(this.people, subject) : byId.get(personId);
      if (person) found.set(subject, { id: person.id, name: ownName(person) });
    }
    return found;
  }
}

export class NoAuthorPeople implements AuthorPeople {
  find(): Promise<Map<string, AuthorPerson>> {
    return Promise.resolve(new Map<string, AuthorPerson>());
  }
}
