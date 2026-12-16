import { randomUUID } from 'node:crypto';
import { FakeSiteSettingsStore } from '../../src/platform/core/ports/__fakes__/FakeSiteSettingsStore.js';
import { describeSiteSettingsStore } from './SiteSettingsStore.contract.js';

describeSiteSettingsStore('FakeSiteSettingsStore', () => ({
  store: new FakeSiteSettingsStore(),
  people: [randomUUID(), randomUUID()],
}));
