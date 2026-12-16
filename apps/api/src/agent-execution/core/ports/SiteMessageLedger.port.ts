export interface SiteMessageEntry {
  readonly conversationId: string;
  readonly clientId: string;
  readonly digest: string;
  readonly personSub: string;
  readonly customerId: string;
  readonly day: string;
}

export interface SiteMessageLedger {
  digestOf(conversationId: string, clientId: string): Promise<string | null>;
  add(entry: SiteMessageEntry): Promise<boolean>;
  remove(conversationId: string, clientId: string): Promise<void>;
  countOfPerson(personSub: string, day: string): Promise<number>;
  countOfCustomer(customerId: string, day: string): Promise<number>;
}

let implementation: SiteMessageLedger | undefined;

export function registerSiteMessageLedger(ledger: SiteMessageLedger): void {
  implementation = ledger;
}

export function getSiteMessageLedger(): SiteMessageLedger {
  if (!implementation) throw new Error('SiteMessageLedger not wired');
  return implementation;
}

export function resetSiteMessageLedger(): void {
  implementation = undefined;
}
