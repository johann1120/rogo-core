import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StoredAuthorPeople } from '../../../src/organization/core/identity/author-people.js';
import { FakePeopleStore } from '../../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { siteSubject } from '../../../src/shared/core/domain/site-subject.js';
import { RecordedAuthorResolver } from '../../../src/work-tracking/core/work-items/authors.js';

async function fixture() {
  const people = new FakePeopleStore();
  const ada = await people.create({
    name: 'Ada',
    identities: [
      { provider: 'auth0', subject: 'auth0|ada' },
      { provider: 'cloudflare', subject: 'ada@example.com' },
    ],
  });
  const grace = await people.create({
    name: 'Grace',
    identities: [{ provider: 'cloudflare', subject: 'grace@example.com' }],
  });
  const resolver = new RecordedAuthorResolver(() => new StoredAuthorPeople(people));
  return { people, ada, grace, resolver };
}

describe('who a recorded author is', () => {
  it('resolves a linked identity and a site subject to the same person, and marks me', async () => {
    const { ada, grace, resolver } = await fixture();
    const siteId = randomUUID();
    const recorded = ['auth0|ada', siteSubject(siteId, ada.id), siteSubject(siteId, grace.id)];
    const author = await resolver.resolve(recorded, ada.id);
    expect(author('auth0|ada')).toEqual({ id: ada.id, name: 'Ada', me: true });
    expect(author(siteSubject(siteId, ada.id))).toEqual({ id: ada.id, name: 'Ada', me: true });
    expect(author(siteSubject(siteId, grace.id))).toEqual({
      id: grace.id,
      name: 'Grace',
      me: false,
    });
    const asNobody = await resolver.resolve(recorded, null);
    expect(asNobody('auth0|ada').me).toBe(false);
  });

  it('keeps the person after their email changes', async () => {
    const { people, grace, resolver } = await fixture();
    const recorded = siteSubject(randomUUID(), grace.id);
    await people.replaceIdentity(
      grace.id,
      { provider: 'cloudflare', subject: 'grace@example.com' },
      { provider: 'cloudflare', subject: 'grace@new.example.com' },
    );
    const author = await resolver.resolve([recorded], grace.id);
    expect(author(recorded)).toEqual({ id: grace.id, name: 'Grace', me: true });
  });

  it('gives an author with no person a stable opaque id that does not carry the recorded value', async () => {
    const { resolver } = await fixture();
    const gone = siteSubject(randomUUID(), randomUUID());
    const author = await resolver.resolve(['auth0|gone', gone, null], null);
    const first = author('auth0|gone');
    expect(first).toEqual({
      id: expect.stringMatching(/^unknown-[0-9a-f]{16}$/) as string,
      name: 'Unknown',
      me: false,
    });
    expect(first.id).not.toContain('gone');
    expect(author('auth0|gone')).toEqual(first);
    expect(author(gone).id).not.toBe(first.id);
    expect(author(null)).toEqual({ id: 'unknown', name: 'Unknown', me: false });
  });

  it('names a system without its id, and the person behind a conversation or an editor', async () => {
    const { ada, resolver } = await fixture();
    const system = `system:${randomUUID()}`;
    const author = await resolver.resolve([system, 'auth0|ada'], ada.id);
    expect(author(system)).toEqual({ id: 'system', name: 'Rogo', me: false });
    expect(author('auth0|other')).toMatchObject({ name: 'Unknown', me: false });
  });

  it('shows no sign-in subject as a name: a person never given a name is Unknown, with their own id', async () => {
    const { people, resolver } = await fixture();
    await people.bootstrap(['auth0|operator']);
    const operator = await people.byIdentity('auth0', 'auth0|operator');
    if (!operator) throw new Error('no operator');
    const author = await resolver.resolve(['auth0|operator'], operator.id);
    expect(author('auth0|operator')).toEqual({ id: operator.id, name: 'Unknown', me: true });
  });

  it('asks for each person once, however many rows name them', async () => {
    const { people, ada, resolver } = await fixture();
    let asked = 0;
    const counting = new RecordedAuthorResolver(() => ({
      find: (subjects) => {
        asked += subjects.length;
        return new StoredAuthorPeople(people).find([...subjects]);
      },
    }));
    const author = await counting.resolve(['auth0|ada', 'auth0|ada', 'auth0|ada', null], ada.id);
    expect(asked).toBe(1);
    expect(author('auth0|ada').me).toBe(true);
    expect(resolver).toBeDefined();
  });
});
