// Prints this stack's operations-hook secret, for the operator to paste into rogo-bots'
// `$SERVICE_DIR/.env` (_plans/change-request-agent-interface.md, 7.7; `prisma/seed-ops-hook.ts`
// says how it is derived). Runs inside the stack's api container, which holds the stack's env:
//
//   pnpm ops-hook:secret                       # develop  -> ROGO_DEVELOP_HOOK_SECRET
//   ROGO_CR_ENV=local pnpm ops-hook:secret     # local    -> ROGO_LOCAL_HOOK_SECRET
//
// It also opens the stored hook's secret and says whether the two agree: a row made before
// ROGO_OPS_HOOK_SECRET was set (or under another HEALTH_TOKEN) keeps the secret it was made with.

import { timingSafeEqual } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  botHooksSealKey,
  OPS_HOOK_STACKS,
  opsHookSecret,
  opsHookStackOf,
} from '../prisma/seed-ops-hook.js';
import { SecretBox } from '../src/run-insights/core/bot-hooks/secrets.js';

// CLI script — console output is intentional.
const out = console;

type Stored = { readonly secret: string } | { readonly note: string };

async function storedSecret(subscriptionId: string, key: string): Promise<Stored> {
  const databaseUrl = process.env['DATABASE_URL'];
  if (databaseUrl === undefined || databaseUrl === '')
    return { note: 'not checked (no DATABASE_URL)' };
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const row = await prisma.botHookSubscription.findUnique({
      where: { id: subscriptionId },
      select: { secretSealed: true },
    });
    if (row === null) return { note: 'not made yet (the seed makes it at the next api start)' };
    return { secret: new SecretBox(key).open(row.secretSealed) };
  } catch (error) {
    return { note: `unreadable (${errorMessage(error)})` };
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  const stack = opsHookStackOf(process.env);
  if (stack === null) {
    out.error(
      `no operations hook on this stack (ROGO_STACK=${process.env['ROGO_STACK'] ?? 'unset'}): ` +
        'it is seeded on rogo-local and rogo-develop only',
    );
    process.exitCode = 1;
    return;
  }
  const secret = opsHookSecret(process.env, stack);
  const key = botHooksSealKey(process.env);
  if (secret === null || key === null) {
    out.error('neither ROGO_OPS_HOOK_SECRET, BOT_HOOKS_SECRET_KEY nor HEALTH_TOKEN is set here');
    process.exitCode = 1;
    return;
  }
  // eslint-disable-next-line security/detect-object-injection -- `stack` is one of the table's literal keys
  const { subscriptionId, botsSecretVar } = OPS_HOOK_STACKS[stack];
  const stored = await storedSecret(subscriptionId, key);
  out.log(`${botsSecretVar}=${secret}`);
  if ('note' in stored) {
    out.error(`# ${stack}: stored hook ${subscriptionId} ${stored.note}`);
  } else if (sameSecret(stored.secret, secret)) {
    out.error(`# ${stack}: the stored hook (${subscriptionId}) signs with this secret`);
  } else {
    out.error(
      `# ${stack}: the stored hook (${subscriptionId}) signs with a DIFFERENT secret — ` +
        'delete the hook and restart the api so the seed remakes it with this one',
    );
    process.exitCode = 1;
  }
}

await main();

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
