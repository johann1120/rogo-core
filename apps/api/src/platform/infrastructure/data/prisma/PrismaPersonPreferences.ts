import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type PersonPreference,
  PREFERENCE_KEYS,
  type PreferenceKey,
  type PreferenceValue,
} from '@rogo/api-schemas';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import {
  type IPersonPreferences,
  PreferenceMismatch,
  type PreferencePut,
} from '../../../core/ports/PersonPreferences.port.js';
import { emptyPreference, nextPreference } from '../../../core/preferences/values.js';

export class PrismaPersonPreferences implements IPersonPreferences {
  constructor(private readonly db: Pick<PrismaClient, 'personPreference' | '$transaction'>) {}
  async get<K extends PreferenceKey>(sub: string, key: K): Promise<PersonPreference<K>> {
    const row = await this.db.personPreference.findUnique({ where: { sub_key: { sub, key } } });
    return row === null
      ? emptyPreference(key)
      : {
          key,
          // eslint-disable-next-line security/detect-object-injection -- key is a closed PreferenceKey.
          value: PREFERENCE_KEYS[key].parse(row.value) as PreferenceValue<K>,
          version: row.version,
          updatedAt: row.updatedAt.toISOString(),
        };
  }
  async put<K extends PreferenceKey>(input: PreferencePut<K>): Promise<PersonPreference<K>> {
    const payloadDigest = sha256(canonicalJson(input));
    return this.db.$transaction(async (tx) => {
      const lockKey = `preferences:${input.sub}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))::text`;
      const receipt = await tx.personPreferenceReceipt.findUnique({
        where: { sub_opId: { sub: input.sub, opId: input.opId } },
      });
      if (receipt !== null) {
        if (receipt.payloadDigest !== payloadDigest) throw new PreferenceMismatch();
        return receipt.answer as unknown as PersonPreference<K>;
      }
      const row = await tx.personPreference.findUnique({
        where: { sub_key: { sub: input.sub, key: input.key } },
      });
      const current: PersonPreference<K> =
        row === null
          ? emptyPreference(input.key)
          : {
              key: input.key,
              value: PREFERENCE_KEYS[input.key].parse(row.value) as PreferenceValue<K>,
              version: row.version,
              updatedAt: row.updatedAt.toISOString(),
            };
      const answer = nextPreference(current, input.value);
      const value = JSON.parse(canonicalJson(answer.value)) as Prisma.InputJsonValue;
      await tx.personPreference.upsert({
        where: { sub_key: { sub: input.sub, key: input.key } },
        create: {
          sub: input.sub,
          key: input.key,
          value,
          version: answer.version,
          updatedAt: new Date(answer.updatedAt),
        },
        update: { value, version: answer.version, updatedAt: new Date(answer.updatedAt) },
      });
      await tx.personPreferenceReceipt.create({
        data: {
          sub: input.sub,
          opId: input.opId,
          key: input.key,
          payloadDigest,
          answer: JSON.parse(canonicalJson(answer)) as Prisma.InputJsonValue,
        },
      });
      return answer;
    });
  }
}
