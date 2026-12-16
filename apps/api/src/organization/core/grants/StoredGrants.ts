import { type Grants, GrantView } from '../ports/Grants.port.js';
import { type PeopleStore, resolveIdentity } from '../ports/PeopleStore.port.js';

export class StoredGrants implements Grants {
  constructor(private readonly people: Pick<PeopleStore, 'byIdentity' | 'grantsFor'>) {}

  async read(sub: string): Promise<GrantView> {
    const person = await resolveIdentity(this.people, sub);
    if (!person) return new GrantView([]);
    return new GrantView(await this.people.grantsFor(person.id), person.id);
  }
}
