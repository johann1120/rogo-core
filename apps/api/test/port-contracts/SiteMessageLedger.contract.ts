import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  SiteMessageEntry,
  SiteMessageLedger,
} from '../../src/agent-execution/core/ports/SiteMessageLedger.port.js';

interface Fixture {
  ledger: SiteMessageLedger;
  teardown?: (conversationIds: string[]) => Promise<void>;
}

export function describeSiteMessageLedger(name: string, setup: () => Fixture | Promise<Fixture>) {
  describe(`SiteMessageLedger — ${name}`, () => {
    let fixture: Fixture;
    const conversations: string[] = [];

    function entry(over: Partial<SiteMessageEntry> = {}): SiteMessageEntry {
      const conversationId = over.conversationId ?? randomUUID();
      conversations.push(conversationId);
      return {
        conversationId,
        clientId: randomUUID(),
        digest: 'a'.repeat(64),
        personSub: `site:${randomUUID()}:${randomUUID()}`,
        customerId: randomUUID(),
        day: '2026-12-15',
        ...over,
      };
    }

    beforeAll(async () => {
      fixture = await setup();
    });
    afterAll(async () => {
      await fixture.teardown?.(conversations);
    });

    it('keeps a message once per conversation and browser id', async () => {
      const first = entry();
      expect(await fixture.ledger.digestOf(first.conversationId, first.clientId)).toBeNull();
      expect(await fixture.ledger.add(first)).toBe(true);
      expect(await fixture.ledger.add(first)).toBe(false);
      expect(await fixture.ledger.add({ ...first, day: '2026-12-16' })).toBe(false);
      expect(await fixture.ledger.add({ ...first, digest: 'b'.repeat(64) })).toBe(false);
      expect(await fixture.ledger.digestOf(first.conversationId, first.clientId)).toBe(
        first.digest,
      );
      expect(await fixture.ledger.digestOf(first.conversationId, randomUUID())).toBeNull();
      expect(await fixture.ledger.digestOf(randomUUID(), first.clientId)).toBeNull();
    });

    it('keeps the same browser id in two conversations apart', async () => {
      const first = entry();
      const second = entry({ clientId: first.clientId });
      expect(await fixture.ledger.add(first)).toBe(true);
      expect(await fixture.ledger.add(second)).toBe(true);
    });

    it('counts a day’s messages per person and per customer', async () => {
      const ada = entry();
      const sameCustomer = { customerId: ada.customerId };
      await fixture.ledger.add(ada);
      await fixture.ledger.add(entry({ ...sameCustomer, personSub: ada.personSub }));
      await fixture.ledger.add(
        entry({ ...sameCustomer, personSub: ada.personSub, day: '2026-12-16' }),
      );
      await fixture.ledger.add(entry(sameCustomer));
      await fixture.ledger.add(entry({ personSub: ada.personSub }));
      expect(await fixture.ledger.countOfPerson(ada.personSub, '2026-12-15')).toBe(3);
      expect(await fixture.ledger.countOfPerson(ada.personSub, '2026-12-16')).toBe(1);
      expect(await fixture.ledger.countOfPerson(ada.personSub, '2026-12-17')).toBe(0);
      expect(await fixture.ledger.countOfCustomer(ada.customerId, '2026-12-15')).toBe(3);
      expect(await fixture.ledger.countOfCustomer(ada.customerId, '2026-12-16')).toBe(1);
      expect(await fixture.ledger.countOfCustomer(randomUUID(), '2026-12-15')).toBe(0);
    });

    it('forgets a removed message, so it neither counts nor is found', async () => {
      const gone = entry();
      await fixture.ledger.add(gone);
      await fixture.ledger.remove(gone.conversationId, gone.clientId);
      await fixture.ledger.remove(gone.conversationId, gone.clientId);
      expect(await fixture.ledger.digestOf(gone.conversationId, gone.clientId)).toBeNull();
      expect(await fixture.ledger.countOfPerson(gone.personSub, gone.day)).toBe(0);
      expect(await fixture.ledger.add(gone)).toBe(true);
    });
  });
}
