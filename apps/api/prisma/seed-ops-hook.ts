// The operations System's hook to the operator's bot (_plans/change-request-agent-interface.md,
// 7.7; _plans/work-tracking-agent-interface.md, 5.4): one subscription per stack, for every
// `cr.signal.*` and every `work.signal.*` type, posted to rogo-bots' hook
// receiver (`bot-hooks`, published on the box's 127.0.0.1:18711). Seeded on local and develop
// only: never in production (its hook is made on the Systems page, against a real receiver) and
// never on e2e (no receiver there; its specs use a fake endpoint).
//
// The two stacks have distinct identities — a fixed subscription id each, and a secret derived
// from the stack's name — so the receiver tells them apart by whose secret verifies
// `X-Rogo-Signature` (rogo-bots `stacks.yaml`: ROGO_LOCAL_HOOK_SECRET, ROGO_DEVELOP_HOOK_SECRET).
//
// The secret is never random, so the operator can know it without reading the database:
//   ROGO_OPS_HOOK_SECRET, when the stack's env sets it; otherwise
//   `rhs_` + base64url(HMAC-SHA256(<the bot hooks seal key>, "rogo-ops-hook:<stack>")),
// the seal key being the one the api seals hook secrets with (BOT_HOOKS_SECRET_KEY, or
// `bot-hooks:<HEALTH_TOKEN>`; infrastructure/wiring.ts). `pnpm ops-hook:secret` prints it
// (apps/api/scripts/ops-hook-secret.ts).
//
// Made once and then the environment's: re-seeding never rotates the secret and leaves the URL,
// the events and `active` as they are (an edit on the Systems page survives every boot, as for
// every org-tree row the seed makes). A signal type the row lacks — a `work.signal.*` on a row made
// before they existed included — is logged, not added: the operator adds it on the Systems page.

import { createHmac } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import {
  HOOKED_EVENT_TYPES,
  type HookedEventType,
  isSignal,
  isWorkSignal,
} from '../src/run-insights/core/bot-hooks/domain.js';
import { SecretBox } from '../src/run-insights/core/bot-hooks/secrets.js';

// Where rogo-bots' receiver listens, seen from inside a Rogo container.
// eslint-disable-next-line sonarjs/no-clear-text-protocols -- the box's own host gateway to a 127.0.0.1-bound port; every delivery is HMAC-signed
export const OPS_HOOK_RECEIVER_URL = 'http://host.docker.internal:18711/hooks/rogo';

// The stacks that seed the hook, each with its own subscription id and the rogo-bots env var
// its secret goes into.
export const OPS_HOOK_STACKS = {
  'rogo-local': {
    subscriptionId: '00000000-0000-4000-8000-000000000311',
    botsSecretVar: 'ROGO_LOCAL_HOOK_SECRET',
  },
  'rogo-develop': {
    subscriptionId: '00000000-0000-4000-8000-000000000312',
    botsSecretVar: 'ROGO_DEVELOP_HOOK_SECRET',
  },
} as const;

export type OpsHookStack = keyof typeof OPS_HOOK_STACKS;

// Every signal type a bot may hook: a change request's and a work item's.
export const OPS_HOOK_EVENTS: readonly HookedEventType[] = HOOKED_EVENT_TYPES.filter(
  (type) => isSignal(type) || isWorkSignal(type),
);

type Env = Readonly<Record<string, string | undefined>>;

// The stack this process seeds the hook for, or null. Every signal must agree: not production
// (NODE_ENV), not the e2e stack (ROGO_SEED_SAMPLE_REPO, which it alone sets), and a compose
// project (ROGO_STACK, from COMPOSE_PROJECT_NAME) that is local's or develop's.
export function opsHookStackOf(env: Env): OpsHookStack | null {
  if (env['NODE_ENV'] === 'production') return null;
  if (env['ROGO_SEED_SAMPLE_REPO'] === 'true') return null;
  const stack = env['ROGO_STACK'];
  return stack === 'rogo-local' || stack === 'rogo-develop' ? stack : null;
}

// The key hook secrets are sealed with — the same expression as the api's wiring, so the
// dispatcher can open what the seed sealed. Null when the env holds neither.
export function botHooksSealKey(env: Env): string | null {
  const key = env['BOT_HOOKS_SECRET_KEY'];
  if (key !== undefined && key !== '') return key;
  const health = env['HEALTH_TOKEN'];
  return health !== undefined && health !== '' ? `bot-hooks:${health}` : null;
}

// The stack's hook secret (header). Null when it cannot be derived.
export function opsHookSecret(env: Env, stack: OpsHookStack): string | null {
  const given = env['ROGO_OPS_HOOK_SECRET'];
  if (given !== undefined && given !== '') return given;
  const key = botHooksSealKey(env);
  if (key === null) return null;
  const mac = createHmac('sha256', key).update(`rogo-ops-hook:${stack}`, 'utf8').digest();
  return `rhs_${mac.toString('base64url')}`;
}

export type OpsHookSeed =
  | { readonly outcome: 'skipped'; readonly reason: string }
  | {
      readonly outcome: 'created' | 'kept';
      readonly stack: OpsHookStack;
      readonly missing: readonly HookedEventType[];
    };

// Creates the stack's hook when it does not exist; an existing one is left exactly as it is.
export async function seedOpsHook(
  db: Pick<Prisma.TransactionClient, 'botHookSubscription'>,
  env: Env,
  systemId: string,
): Promise<OpsHookSeed> {
  const stack = opsHookStackOf(env);
  if (stack === null) {
    return {
      outcome: 'skipped',
      reason: `not local or develop (ROGO_STACK=${env['ROGO_STACK'] ?? 'unset'})`,
    };
  }
  // eslint-disable-next-line security/detect-object-injection -- `stack` is one of the table's literal keys
  const { subscriptionId } = OPS_HOOK_STACKS[stack];
  const existing = await db.botHookSubscription.findUnique({
    where: { id: subscriptionId },
    select: { events: true },
  });
  if (existing !== null) {
    const missing = OPS_HOOK_EVENTS.filter((type) => !existing.events.includes(type));
    return { outcome: 'kept', stack, missing };
  }
  const secret = opsHookSecret(env, stack);
  const key = botHooksSealKey(env);
  if (secret === null || key === null) {
    return { outcome: 'skipped', reason: 'no BOT_HOOKS_SECRET_KEY or HEALTH_TOKEN to seal with' };
  }
  // `update` is empty: a concurrent boot that created it first wins, and nothing is rotated.
  await db.botHookSubscription.upsert({
    where: { id: subscriptionId },
    update: {},
    create: {
      id: subscriptionId,
      systemId,
      customerId: null,
      url: OPS_HOOK_RECEIVER_URL,
      events: [...OPS_HOOK_EVENTS],
      secretSealed: new SecretBox(key).seal(secret),
      active: true,
      createdBy: 'seed',
    },
  });
  return { outcome: 'created', stack, missing: [] };
}
