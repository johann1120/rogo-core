// The lock around the Dispatcher's acting (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7c, "When it evaluates"): a Postgres advisory lock per customer, taken with
// `pg_try_advisory_xact_lock` in a transaction of its own with an explicit timeout, held while it
// starts what it starts. A second evaluation of the customer skips. It only saves wasted work:
// what stops a double start is the start's claim (7a). The first advisory lock in the codebase.

import type { PrismaClient } from '@prisma/client';

// Long enough for the starts of one evaluation (each cuts a branch and asks Temporal).
const ACTING_TIMEOUT_MS = 30_000;

export function actingLock(prisma: PrismaClient) {
  return async <T>(customerId: string, act: () => Promise<T>): Promise<T | null> =>
    prisma.$transaction(
      async (tx) => {
        const key = `dispatch:${customerId}`;
        const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`;
        if (row?.locked !== true) return null;
        return act();
      },
      { timeout: ACTING_TIMEOUT_MS, maxWait: ACTING_TIMEOUT_MS },
    );
}
