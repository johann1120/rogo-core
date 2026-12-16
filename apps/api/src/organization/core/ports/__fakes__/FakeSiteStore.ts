import { randomUUID } from 'node:crypto';
import {
  type Site,
  type SiteInput,
  type SiteStore,
  SiteStoreError,
  validateSite,
} from '../SiteStore.port.js';

export class FakeSiteStore implements SiteStore {
  private readonly sites = new Map<string, Site>();

  constructor(private readonly customers?: readonly string[]) {}

  async add(input: SiteInput): Promise<Site> {
    const site = validateSite(input);
    if (this.customers && !this.customers.includes(site.customerId))
      throw new SiteStoreError('UNKNOWN_CUSTOMER');
    for (const held of this.sites.values()) {
      if (
        held.customerId === site.customerId ||
        held.certificate === site.certificate ||
        held.accessAudience === site.accessAudience
      )
        throw new SiteStoreError('DUPLICATE_SITE');
    }
    const added = { id: randomUUID(), ...site };
    this.sites.set(added.id, added);
    return structuredClone(added);
  }

  async byId(id: string): Promise<Site | null> {
    return structuredClone(this.sites.get(id) ?? null);
  }

  async byCertificate(certificate: string): Promise<Site | null> {
    const found = [...this.sites.values()].find((site) => site.certificate === certificate);
    return structuredClone(found ?? null);
  }

  async ofCustomers(customerIds: readonly string[]): Promise<Site[]> {
    return structuredClone(
      [...this.sites.values()]
        .filter((site) => customerIds.includes(site.customerId))
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    );
  }

  async remove(id: string): Promise<Site | null> {
    const site = this.sites.get(id);
    this.sites.delete(id);
    return site ?? null;
  }
}
