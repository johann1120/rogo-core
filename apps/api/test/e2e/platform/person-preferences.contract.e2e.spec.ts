import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { PreferenceKey } from '@rogo/api-schemas';
import type { PreferencePut } from '../../../src/platform/core/ports/PersonPreferences.port.js';
import { PrismaPersonPreferences } from '../../../src/platform/infrastructure/data/prisma/PrismaPersonPreferences.js';
import { describePersonPreferencesContract } from '../../port-contracts/PersonPreferences.contract.js';

describePersonPreferencesContract('PrismaPersonPreferences (PostgreSQL)', () => {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const people = new Set<string>();
  class Port extends PrismaPersonPreferences {
    override put<K extends PreferenceKey>(input: PreferencePut<K>) {
      people.add(input.sub);
      return super.put(input);
    }
  }
  return {
    port: new Port(prisma),
    teardown: async () => {
      const where = { sub: { in: [...people] } };
      await prisma.personPreference.deleteMany({ where });
      await prisma.personPreferenceReceipt.deleteMany({ where });
      await prisma.$disconnect();
    },
  };
});
