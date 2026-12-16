import type { SiteMessageEntry, SiteMessageLedger } from '../SiteMessageLedger.port.js';

const keyOf = (conversationId: string, clientId: string) =>
  JSON.stringify([conversationId, clientId]);

export class FakeSiteMessageLedger implements SiteMessageLedger {
  private readonly entries = new Map<string, SiteMessageEntry>();

  digestOf(conversationId: string, clientId: string): Promise<string | null> {
    return Promise.resolve(this.entries.get(keyOf(conversationId, clientId))?.digest ?? null);
  }

  add(entry: SiteMessageEntry): Promise<boolean> {
    const key = keyOf(entry.conversationId, entry.clientId);
    if (this.entries.has(key)) return Promise.resolve(false);
    this.entries.set(key, { ...entry });
    return Promise.resolve(true);
  }

  remove(conversationId: string, clientId: string): Promise<void> {
    this.entries.delete(keyOf(conversationId, clientId));
    return Promise.resolve();
  }

  countOfPerson(personSub: string, day: string): Promise<number> {
    const mine = [...this.entries.values()].filter(
      (entry) => entry.personSub === personSub && entry.day === day,
    );
    return Promise.resolve(mine.length);
  }

  countOfCustomer(customerId: string, day: string): Promise<number> {
    const theirs = [...this.entries.values()].filter(
      (entry) => entry.customerId === customerId && entry.day === day,
    );
    return Promise.resolve(theirs.length);
  }
}
