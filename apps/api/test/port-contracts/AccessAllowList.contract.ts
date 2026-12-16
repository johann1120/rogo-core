import { beforeEach, describe, expect, it } from 'vitest';
import type { AccessAllowList } from '../../src/organization/core/ports/AccessAllowList.port.js';

export interface AllowListHarness {
  list: AccessAllowList;
  revoked(): string[];
  fail(kind: 'UNAVAILABLE' | 'REFUSED' | null): void;
}

const acme = { accessTeam: 'acme', accessAudience: 'aud-acme' };
const other = { accessTeam: 'other', accessAudience: 'aud-other' };

export function describeAccessAllowList(
  name: string,
  setup: () => AllowListHarness | Promise<AllowListHarness>,
) {
  describe(`AccessAllowList — ${name}`, () => {
    let h: AllowListHarness;
    beforeEach(async () => {
      h = await setup();
    });

    it('adds and removes an email for one application, any number of times', async () => {
      expect(await h.list.has(acme, 'ada@example.com')).toBe(false);
      await h.list.add(acme, ' Ada@Example.com ');
      await h.list.add(acme, 'ada@example.com');
      await h.list.add(acme, 'bob@example.com');
      expect(await h.list.has(acme, 'ADA@example.com')).toBe(true);
      expect(await h.list.has(acme, 'bob@example.com')).toBe(true);
      expect(await h.list.has(other, 'ada@example.com')).toBe(false);
      await h.list.remove(acme, 'Ada@example.com');
      await h.list.remove(acme, 'ada@example.com');
      expect(await h.list.has(acme, 'ada@example.com')).toBe(false);
      expect(await h.list.has(acme, 'bob@example.com')).toBe(true);
      await h.list.remove(acme, 'bob@example.com');
      expect(await h.list.has(acme, 'bob@example.com')).toBe(false);
      await h.list.add(acme, 'bob@example.com');
      expect(await h.list.has(acme, 'bob@example.com')).toBe(true);
    });

    it('ends a person’s sessions', async () => {
      await h.list.revokeSessions(acme, 'Ada@Example.com');
      expect(h.revoked()).toEqual(['ada@example.com']);
    });

    it.each(['UNAVAILABLE', 'REFUSED'] as const)('says %s and changes nothing', async (kind) => {
      await h.list.add(acme, 'ada@example.com');
      h.fail(kind);
      await expect(h.list.add(acme, 'bob@example.com')).rejects.toMatchObject({ code: kind });
      h.fail(kind);
      await expect(h.list.remove(acme, 'ada@example.com')).rejects.toMatchObject({ code: kind });
      h.fail(kind);
      await expect(h.list.revokeSessions(acme, 'ada@example.com')).rejects.toMatchObject({
        code: kind,
      });
      h.fail(null);
      expect(await h.list.has(acme, 'ada@example.com')).toBe(true);
      expect(await h.list.has(acme, 'bob@example.com')).toBe(false);
      expect(h.revoked()).toEqual([]);
    });
  });
}
