import type {
  SiteSettingAt,
  SiteSettingsStore,
  SiteSettingValue,
} from '../SiteSettingsStore.port.js';

const keyOf = ({ personId, scope, key }: SiteSettingAt) => JSON.stringify([personId, scope, key]);

export class FakeSiteSettingsStore implements SiteSettingsStore {
  private readonly values = new Map<string, SiteSettingValue>();

  get(at: SiteSettingAt): Promise<SiteSettingValue | null> {
    const held = this.values.get(keyOf(at));
    return Promise.resolve(held ? structuredClone(held) : null);
  }

  put(at: SiteSettingAt, value: SiteSettingValue): Promise<void> {
    this.values.set(keyOf(at), structuredClone(value));
    return Promise.resolve();
  }
}
