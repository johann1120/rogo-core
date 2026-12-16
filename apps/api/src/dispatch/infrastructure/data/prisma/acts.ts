// The Dispatcher's switch as its readers read it (_plans/settings-registry/settings-registry.md,
// 6.1): the customer's `dispatcher.acts` override, read straight from
// `setting_overrides` — never through the settings reader's 30 s cache, so a switch flipped in one
// process is read by the next evaluation or start at once — and resolved as the registry resolves
// it: the declared default (off), then an override at the customer's scope. An override its
// declaration refuses (not a boolean) reads as the default.
//
// On a transaction (start admission reads it inside its lock) or the client (the report, the
// Dispatcher's pass).

import type { Prisma } from '@prisma/client';

import { DISPATCH_ACTS } from '../../../../platform/core/domain/settings/dispatcher.js';
import { resolveSetting } from '../../../../platform/core/domain/settings/resolve.js';
import { overrideOf } from '../../../../platform/infrastructure/data/prisma/PrismaSettingOverrides.js';

export async function readActs(
  db: Pick<Prisma.TransactionClient, 'settingOverride'>,
  customerId: string,
): Promise<boolean> {
  const rows = await db.settingOverride.findMany({
    where: {
      key: { in: [DISPATCH_ACTS.key, ...(DISPATCH_ACTS.formerly ?? [])] },
      scopeLevel: 'customer',
      scopeId: customerId,
    },
  });
  return resolveSetting(DISPATCH_ACTS, {
    overrides: rows.map((row) => overrideOf(row)),
    chain: [{ level: 'customer', id: customerId }],
    env: {},
  }).value;
}
