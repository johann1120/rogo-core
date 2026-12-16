export interface SiteSettingAt {
  personId: string;
  scope: string;
  key: string;
}

export type SiteSettingValue = Record<string, unknown>;

export interface SiteSettingsStore {
  get(at: SiteSettingAt): Promise<SiteSettingValue | null>;
  put(at: SiteSettingAt, value: SiteSettingValue): Promise<void>;
}

let store: SiteSettingsStore | undefined;

export function registerSiteSettingsStore(impl: SiteSettingsStore): void {
  store = impl;
}

export function getSiteSettingsStore(): SiteSettingsStore {
  if (!store) throw new Error('SiteSettingsStore not wired');
  return store;
}

export function resetSiteSettingsStore(): void {
  store = undefined;
}
