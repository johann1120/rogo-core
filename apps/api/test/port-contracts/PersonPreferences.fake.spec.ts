import { InMemoryPersonPreferences } from '../../src/platform/core/ports/__fakes__/InMemoryPersonPreferences.js';
import { describePersonPreferencesContract } from './PersonPreferences.contract.js';

describePersonPreferencesContract(
  'InMemoryPersonPreferences',
  () => new InMemoryPersonPreferences(),
);
