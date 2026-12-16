import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ICustomerReleaseStore } from '../../src/change-requests/core/ports/CustomerReleaseStore.port.js';

interface Fixture {
  store: ICustomerReleaseStore;
  repositories: [string, string];
  teardown?: () => Promise<void>;
}

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

export function describeCustomerReleaseStore(
  name: string,
  setup: () => Fixture | Promise<Fixture>,
) {
  describe(`CustomerReleaseStore — ${name}`, () => {
    let fixture: Fixture;
    beforeAll(async () => {
      fixture = await setup();
    });
    afterAll(async () => {
      await fixture.teardown?.();
    });

    it('keeps a release per repository and commit: the commit, when, and who or what said so', async () => {
      const [repositoryId, other] = fixture.repositories;
      const first = await fixture.store.record({
        repositoryId,
        commit: A,
        source: 'operator',
        by: 'auth0|operator',
        at: new Date('2026-12-01T10:00:00.000Z'),
      });
      expect(first.repeated).toBe(false);
      expect(first.release).toEqual({
        id: expect.any(String) as string,
        repositoryId,
        commit: A,
        source: 'operator',
        by: 'auth0|operator',
        at: new Date('2026-12-01T10:00:00.000Z'),
      });
      const later = await fixture.store.record({
        repositoryId,
        commit: B,
        source: 'operator',
        by: 'auth0|other',
        at: new Date('2026-12-02T10:00:00.000Z'),
      });
      await fixture.store.record({
        repositoryId: other,
        commit: A,
        source: 'operator',
        by: 'auth0|operator',
        at: new Date('2026-12-03T10:00:00.000Z'),
      });
      const mine = await fixture.store.ofRepositories([repositoryId]);
      expect(mine.map((release) => release.id)).toEqual([first.release.id, later.release.id]);
      const both = await fixture.store.ofRepositories([repositoryId, other]);
      expect(both.map((release) => release.commit)).toEqual([A, B, A]);
      expect(await fixture.store.ofRepositories([])).toEqual([]);
    });

    it('answers the first record when the same commit is marked again', async () => {
      const [, repositoryId] = fixture.repositories;
      const first = await fixture.store.record({
        repositoryId,
        commit: B,
        source: 'operator',
        by: 'auth0|operator',
        at: new Date('2026-12-04T10:00:00.000Z'),
      });
      const again = await fixture.store.record({
        repositoryId,
        commit: B,
        source: 'operator',
        by: 'auth0|other',
        at: new Date('2026-12-05T10:00:00.000Z'),
      });
      expect(again).toEqual({ release: first.release, repeated: true });
      const kept = await fixture.store.ofRepositories([repositoryId]);
      expect(kept.filter((release) => release.commit === B)).toHaveLength(1);
    });
  });
}
