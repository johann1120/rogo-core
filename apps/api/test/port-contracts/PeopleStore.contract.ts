import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PeopleStore } from '../../src/organization/core/ports/PeopleStore.port.js';
import type { GrantPlace } from '../../src/shared/core/domain/permission.js';

interface Fixture {
  store: PeopleStore;
  places: Exclude<GrantPlace, { kind: 'everything' }>[];
  seeded?: boolean;
  teardown?(): Promise<void>;
}

const everything = { kind: 'everything' } as const;

export function describePeopleStore(
  name: string,
  setup: (prefix: string) => Fixture | Promise<Fixture>,
) {
  describe(`PeopleStore — ${name}`, () => {
    const prefix = randomUUID();
    const identity = (subject: string, provider = 'auth0') => ({
      provider,
      subject: prefix + subject,
    });
    let fixture: Fixture;
    let store: PeopleStore;
    beforeAll(async () => {
      fixture = await setup(prefix);
      store = fixture.store;
    });
    afterAll(async () => {
      await fixture.teardown?.();
    });

    it('bootstraps atomically once and never restores revoked roles', async () => {
      const alice = identity('alice');
      const alias = identity('alias');
      const bob = identity('bob');
      const person = await store.create({ name: 'Alice', identities: [alice, alias] });
      const subjects = [alice.subject, alias.subject, bob.subject, bob.subject];
      await store.bootstrap([]);
      if (fixture.seeded) {
        await store.bootstrap(subjects);
        expect(await store.grantsFor(person.id)).toEqual([]);
        expect(await store.byIdentity(bob.provider, bob.subject)).toBeNull();
        return;
      }
      await expect(store.bootstrap([bob.subject, ' '])).rejects.toMatchObject({
        code: 'INVALID_PERSON',
      });
      expect(await store.byIdentity(bob.provider, bob.subject)).toBeNull();
      await Promise.all([store.bootstrap(subjects), store.bootstrap(subjects)]);
      const second = await store.byIdentity(bob.provider, bob.subject);
      if (!second) throw new Error('Missing operator');
      for (const id of [person.id, second.id]) {
        const grants = await store.grantsFor(id);
        expect(grants).toMatchObject([{ personId: id, role: 'super_admin', place: everything }]);
        const [grant] = grants;
        if (!grant) throw new Error('Missing grant');
        await store.remove(grant.id);
      }
      await store.bootstrap([...subjects, `${prefix}extra`]);
      expect(await store.byIdentity('auth0', `${prefix}extra`)).toBeNull();
      expect(await store.grantsFor(person.id)).toEqual([]);
      expect(await store.grantsFor(second.id)).toEqual([]);
    });

    it('qualifies identities by provider, refuses unknown identities, and detaches returned data', async () => {
      const first = identity('same');
      const second = identity('another');
      const other = identity('same', 'email');
      expect(await store.byIdentity(first.provider, first.subject)).toBeNull();
      const person = await store.create({ name: 'One', identities: [first, second] });
      const otherPerson = await store.create({ name: 'Other', identities: [other] });
      expect(person.id).not.toEqual(otherPerson.id);
      expect(person.id).not.toEqual(first.subject);
      person.identities.length = 0;
      for (const item of [first, second]) {
        const answer = await store.byIdentity(item.provider, item.subject);
        expect(answer).toMatchObject({ id: person.id, name: 'One' });
        expect(answer?.identities).toEqual(expect.arrayContaining([first, second]));
      }
      expect(await store.byIdentity(other.provider, other.subject)).toEqual(otherPerson);
    });

    it('refuses invalid people and duplicate identities without partial writes', async () => {
      const used = identity('used');
      const free = identity('free');
      for (const input of [
        { name: 'Empty', identities: [] },
        { name: ' ', identities: [free] },
        { name: 'Machine', identities: [identity('service@clients')] },
        { name: 'Malformed', identities: [identity('other', ' ')] },
      ]) {
        await expect(store.create(input)).rejects.toMatchObject({ code: 'INVALID_PERSON' });
      }
      await expect(store.create({ name: 'Twice', identities: [free, free] })).rejects.toMatchObject(
        { code: 'DUPLICATE_IDENTITY' },
      );
      await store.create({ name: 'Original', identities: [used] });
      await expect(
        store.create({ name: 'Conflict', identities: [free, used] }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_IDENTITY' });
      expect(await store.byIdentity(free.provider, free.subject)).toBeNull();
    });

    it('adds an identity to a person and replaces one in a single update', async () => {
      const first = identity('linked');
      const email = { provider: 'cloudflare', subject: `${prefix}Ada@Example.com` };
      const lower = { provider: 'cloudflare', subject: email.subject.toLowerCase() };
      const person = await store.create({ name: 'Linked', identities: [first] });
      const other = await store.create({ name: 'Other', identities: [identity('unlinked')] });
      const added = await store.addIdentity(person.id, email);
      expect(added.identities).toEqual(expect.arrayContaining([first, lower]));
      expect(await store.byIdentity('cloudflare', email.subject)).toMatchObject({ id: person.id });
      expect(await store.byIdentity('cloudflare', lower.subject)).toMatchObject({ id: person.id });
      await expect(store.addIdentity(other.id, lower)).rejects.toMatchObject({
        code: 'DUPLICATE_IDENTITY',
      });
      await expect(store.addIdentity(randomUUID(), identity('nobody'))).rejects.toMatchObject({
        code: 'UNKNOWN_PERSON',
      });
      await expect(
        store.addIdentity(person.id, { provider: 'cloudflare', subject: 'not an email' }),
      ).rejects.toMatchObject({ code: 'INVALID_PERSON' });
      const moved = { provider: 'cloudflare', subject: `${prefix}ada@new.example.com` };
      const replaced = await store.replaceIdentity(person.id, email, {
        ...moved,
        subject: moved.subject.toUpperCase(),
      });
      expect(replaced.identities).toEqual(expect.arrayContaining([first, moved]));
      expect(replaced.identities).toHaveLength(2);
      expect(await store.byIdentity('cloudflare', lower.subject)).toBeNull();
      expect(await store.byIdentity('cloudflare', moved.subject)).toMatchObject({ id: person.id });
      await expect(store.replaceIdentity(person.id, lower, moved)).rejects.toMatchObject({
        code: 'UNKNOWN_IDENTITY',
      });
      await expect(store.replaceIdentity(other.id, moved, lower)).rejects.toMatchObject({
        code: 'UNKNOWN_IDENTITY',
      });
      await expect(
        store.replaceIdentity(other.id, identity('unlinked'), moved),
      ).rejects.toMatchObject({ code: 'DUPLICATE_IDENTITY' });
      await expect(store.replaceIdentity(randomUUID(), moved, lower)).rejects.toMatchObject({
        code: 'UNKNOWN_PERSON',
      });
      expect(await store.byIdentity('auth0', identity('unlinked').subject)).toMatchObject({
        id: other.id,
      });
    });

    it('reads people by id, leaving out the ones it does not know', async () => {
      const a = await store.create({ name: 'A', identities: [identity('by-id-a')] });
      const b = await store.create({ name: 'B', identities: [identity('by-id-b')] });
      const found = await store.byIds([a.id, b.id, a.id, randomUUID()]);
      expect(found).toHaveLength(2);
      expect(found).toEqual(expect.arrayContaining([a, b]));
      expect(await store.byIds([])).toEqual([]);
    });

    it('persists scoped grants independently at all four levels, plus all-access', async () => {
      const { id } = await store.create({ name: 'Many', identities: [identity('many')] });
      const other = await store.create({ name: 'None', identities: [identity('none')] });
      for (const place of fixture.places) {
        for (const role of ['viewer', 'requester', 'product_owner', 'engineer'] as const) {
          const grant = await store.give(id, role, place);
          expect(grant).toMatchObject({ personId: id, role, place });
          expect(await store.grantsFor(id)).toContainEqual(grant);
        }
      }
      const grant = await store.give(id, 'super_admin', everything);
      expect(await store.grantsFor(id)).toContainEqual(grant);
      expect(await store.grantsFor(id)).toHaveLength(17);
      expect(await store.grantsFor(other.id)).toEqual([]);
    });

    it('reads the live grants at given places and no others', async () => {
      const { id } = await store.create({ name: 'Placed', identities: [identity('placed')] });
      const [first, second] = fixture.places;
      if (!first || !second) throw new Error('Missing places');
      const kept = await store.give(id, 'viewer', first);
      const gone = await store.give(id, 'requester', second);
      await store.remove(gone.id);
      const at = await store.grantsAt([first, second]);
      expect(at).toContainEqual(kept);
      expect(at.map((grant) => grant.id)).not.toContain(gone.id);
      expect(at.every((grant) => grant.place.kind !== 'everything')).toBe(true);
      expect(await store.grantsAt([])).toEqual([]);
      await store.remove(kept.id);
    });

    it('rejects duplicate live grants even on a race and revokes only once', async () => {
      const { id } = await store.create({ name: 'Racing', identities: [identity('racing')] });
      const [place] = fixture.places;
      if (!place) throw new Error('Missing place');
      for (const [role, scope] of [
        ['viewer', place],
        ['super_admin', everything],
      ] as const) {
        const give = () => store.give(id, role, scope);
        const results = await Promise.allSettled([give(), give()]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({
          reason: { code: 'DUPLICATE_GRANT' },
        });
        const [grant] = await store.grantsFor(id);
        if (!grant) throw new Error('Missing grant');
        const removed = await Promise.all([store.remove(grant.id), store.remove(grant.id)]);
        expect(removed).toEqual(expect.arrayContaining([grant, null]));
        expect(await store.grantsFor(id)).toEqual([]);
        const again = await give();
        expect(again.id).not.toBe(grant.id);
        expect(await store.remove(grant.id)).toBeNull();
        expect(await store.remove(again.id)).toEqual(again);
      }
    });

    it('refuses unknown people, nonexistent places, admin and invalid role/place combinations', async () => {
      const { id } = await store.create({
        name: 'Restricted',
        identities: [identity('restricted')],
      });
      const [place] = fixture.places;
      if (!place) throw new Error('Missing place');
      await expect(store.give(randomUUID(), 'viewer', place)).rejects.toMatchObject({
        code: 'UNKNOWN_PERSON',
      });
      for (const bad of [
        () => store.give(id, 'admin', place),
        () => store.give(id, 'admin', everything),
        () => store.give(id, 'super_admin', place),
        () => store.give(id, 'viewer', everything),
        () => store.give(id, 'viewer', { kind: 'project', id: randomUUID() }),
        () => store.give(id, 'viewer', { kind: 'customer', id: '' }),
      ]) {
        await expect(bad()).rejects.toMatchObject({ code: 'INVALID_GRANT' });
      }
      expect(await store.grantsFor(id)).toEqual([]);
    });
  });
}
