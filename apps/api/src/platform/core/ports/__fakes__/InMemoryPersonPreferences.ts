import type { PersonPreference, PreferenceKey } from '@rogo/api-schemas';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { emptyPreference, nextPreference } from '../../preferences/values.js';
import {
  type IPersonPreferences,
  PreferenceMismatch,
  type PreferencePut,
} from '../PersonPreferences.port.js';

export class InMemoryPersonPreferences implements IPersonPreferences {
  private readonly rows = new Map<string, PersonPreference>();
  private readonly receipts = new Map<string, { digest: string; answer: PersonPreference }>();
  private tail: Promise<unknown> = Promise.resolve();
  get<K extends PreferenceKey>(sub: string, key: K): Promise<PersonPreference<K>> {
    return Promise.resolve(
      structuredClone(
        this.rows.get(`${sub}:${key}`) ?? emptyPreference(key),
      ) as PersonPreference<K>,
    );
  }
  put<K extends PreferenceKey>(input: PreferencePut<K>): Promise<PersonPreference<K>> {
    const result = this.tail.then(async () => {
      const digest = sha256(canonicalJson(input));
      const receiptKey = `${input.sub}:${input.opId}`;
      const receipt = this.receipts.get(receiptKey);
      if (receipt !== undefined) {
        if (receipt.digest !== digest) throw new PreferenceMismatch();
        return structuredClone(receipt.answer) as PersonPreference<K>;
      }
      const answer = nextPreference(await this.get(input.sub, input.key), input.value);
      this.rows.set(`${input.sub}:${input.key}`, structuredClone(answer));
      this.receipts.set(receiptKey, { digest, answer: structuredClone(answer) });
      return answer;
    });
    this.tail = result.catch(() => null);
    return result;
  }
}
