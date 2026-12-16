import type { PersonPreference, PersonPreferenceReceipt, Prisma } from '@prisma/client';
import { PrismaPersonPreferences } from '../../src/platform/infrastructure/data/prisma/PrismaPersonPreferences.js';
import { describePersonPreferencesContract } from './PersonPreferences.contract.js';

function clientStub(): ConstructorParameters<typeof PrismaPersonPreferences>[0] {
  let preferences: PersonPreference[] = [];
  let receipts: PersonPreferenceReceipt[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const personPreference = {
    findUnique: ({ where }: { where: { sub_key: { sub: string; key: string } } }) =>
      Promise.resolve(
        structuredClone(
          preferences.find(
            (row) => row.sub === where.sub_key.sub && row.key === where.sub_key.key,
          ) ?? null,
        ),
      ),
    upsert: ({
      where,
      create,
      update,
    }: {
      where: { sub_key: { sub: string; key: string } };
      create: PersonPreference;
      update: Pick<PersonPreference, 'value' | 'version' | 'updatedAt'>;
    }) => {
      let row = preferences.find(
        (value) => value.sub === where.sub_key.sub && value.key === where.sub_key.key,
      );
      if (row === undefined) {
        row = structuredClone(create);
        preferences.push(row);
      } else Object.assign(row, structuredClone(update));
      return Promise.resolve(structuredClone(row));
    },
  };
  const tx = {
    personPreference,
    $queryRaw: () => Promise.resolve([]),
    personPreferenceReceipt: {
      findUnique: ({ where }: { where: { sub_opId: { sub: string; opId: string } } }) =>
        Promise.resolve(
          structuredClone(
            receipts.find(
              (row) => row.sub === where.sub_opId.sub && row.opId === where.sub_opId.opId,
            ) ?? null,
          ),
        ),
      create: ({ data }: { data: Omit<PersonPreferenceReceipt, 'createdAt'> }) => {
        const row = { ...structuredClone(data), createdAt: new Date() };
        receipts.push(row);
        return Promise.resolve(structuredClone(row));
      },
    },
  };
  return {
    personPreference,
    $transaction: <T>(act: (tx: Prisma.TransactionClient) => Promise<T>) => {
      const result = tail.then(async () => {
        const before = structuredClone({ preferences, receipts });
        try {
          return await act(tx as unknown as Prisma.TransactionClient);
        } catch (error) {
          ({ preferences, receipts } = before);
          throw error;
        }
      });
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as ConstructorParameters<typeof PrismaPersonPreferences>[0];
}
describePersonPreferencesContract(
  'PrismaPersonPreferences (client stub)',
  () => new PrismaPersonPreferences(clientStub()),
);
