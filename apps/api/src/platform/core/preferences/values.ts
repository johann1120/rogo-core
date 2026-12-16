import {
  DEFAULT_PREFERENCES,
  type PersonPreference,
  type PreferenceKey,
  type PreferenceValue,
  preferenceValueAfter,
} from '@rogo/api-schemas';

export function emptyPreference<K extends PreferenceKey>(key: K): PersonPreference<K> {
  return {
    key,
    // eslint-disable-next-line security/detect-object-injection -- key is a closed PreferenceKey.
    value: structuredClone(DEFAULT_PREFERENCES[key]) as PreferenceValue<K>,
    version: 0,
    updatedAt: null,
  };
}
export function nextPreference<K extends PreferenceKey>(
  current: PersonPreference<K>,
  value: PreferenceValue<K>,
): PersonPreference<K> & { updatedAt: string } {
  return {
    key: current.key,
    value: preferenceValueAfter(current.key, current.value, value),
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
  };
}
