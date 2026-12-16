export interface Site {
  id: string;
  customerId: string;
  name: string;
  link: string;
  accessTeam: string;
  accessAudience: string;
  certificate: string;
}

export type SiteInput = Omit<Site, 'id'>;

export interface SiteStore {
  add(input: SiteInput): Promise<Site>;
  byId(id: string): Promise<Site | null>;
  byCertificate(certificate: string): Promise<Site | null>;
  ofCustomers(customerIds: readonly string[]): Promise<Site[]>;
  remove(id: string): Promise<Site | null>;
}

export class SiteStoreError extends Error {
  constructor(readonly code: 'DUPLICATE_SITE' | 'UNKNOWN_CUSTOMER' | 'INVALID_SITE') {
    super(code);
  }
}

const FINGERPRINT = /^[0-9a-f]{64}$/;
const TEAM = /^[a-z0-9][a-z0-9-]*$/;

export function certificateFingerprint(value: string): string {
  return value.replaceAll(':', '').trim().toLowerCase();
}

export function validateSite(input: SiteInput): SiteInput {
  const site = {
    customerId: input.customerId,
    name: input.name.trim(),
    link: input.link.trim(),
    accessTeam: input.accessTeam.trim().toLowerCase(),
    accessAudience: input.accessAudience.trim(),
    certificate: certificateFingerprint(input.certificate),
  };
  const https = URL.canParse(site.link) && new URL(site.link).protocol === 'https:';
  if (
    !site.name ||
    !https ||
    !TEAM.test(site.accessTeam) ||
    !site.accessAudience ||
    !FINGERPRINT.test(site.certificate)
  )
    throw new SiteStoreError('INVALID_SITE');
  return site;
}

let store: SiteStore | undefined;

export function registerSiteStore(impl: SiteStore): void {
  store = impl;
}

export function getSiteStore(): SiteStore {
  if (!store) throw new Error('SiteStore not wired');
  return store;
}

export function resetSiteStore(): void {
  store = undefined;
}
