import type { PersonPreference, PreferenceKey, PreferenceValue } from '@rogo/api-schemas';
import { DomainError } from '../../../shared/core/domain/errors.js';

export interface PreferencePut<K extends PreferenceKey = PreferenceKey> {
  sub: string;
  key: K;
  value: PreferenceValue<K>;
  opId: string;
  baseVersion: number;
}
export interface IPersonPreferences {
  get<K extends PreferenceKey>(sub: string, key: K): Promise<PersonPreference<K>>;
  put<K extends PreferenceKey>(input: PreferencePut<K>): Promise<PersonPreference<K>>;
}
export class PreferenceMismatch extends DomainError {
  readonly code = 'OP_MISMATCH';
  constructor() {
    super('Operation id was used with another preference write');
  }
}
let implementation: IPersonPreferences | undefined;
export function registerPersonPreferences(port: IPersonPreferences) {
  implementation = port;
}
export function getPersonPreferences(): IPersonPreferences {
  if (!implementation) throw new Error('PersonPreferences not wired');
  return implementation;
}
export function resetPersonPreferences() {
  implementation = undefined;
}
