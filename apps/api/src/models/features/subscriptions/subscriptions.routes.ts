// The subscriptions of this environment (_plans/subscription-fallback/design.md,
// D1, D7, D11). Mounted at `/api/subscriptions`. One row per subscription
// harness, created by the seed; nothing is created or deleted here. The
// settings are the operator's: enabled, max concurrent, minimum percent left.
//
// Clearing a cooldown is how a subscription comes back after a re-login or a
// reset the operator knows of before its time; clearing the leases drops every
// slot held, live or not — what a reset after a crash, or an e2e setup, needs.

import {
  harnessIdSchema,
  type PlanFigures,
  type PlanMonthQuery,
  planMonthQuerySchema,
  type Subscription,
  type UpdateSubscriptionBody,
  updateSubscriptionBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import {
  type HarnessId,
  harnessCapabilities,
} from '../../../agent-execution/core/domain/execution-profile.js';
import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { conflict, HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { monthOf, planFiguresOf } from '../../core/domain/subscriptions/plan-figures.js';
import { LEASE_TTL_MS, usageToJson } from '../../core/domain/subscriptions/subscription.js';
import { getModelRates } from '../../core/ports/ModelRates.port.js';
import { getPlanMonths } from '../../core/ports/PlanMonths.port.js';
import { hasSubscriptionLogin } from '../../core/ports/SubscriptionLogin.port.js';
import {
  getSubscriptionStore,
  type SubscriptionStateView,
} from '../../core/ports/SubscriptionStore.port.js';
import { getSubscriptionUsageProbe } from '../../core/ports/SubscriptionUsageProbe.port.js';

export const subscriptionsRouter: ExpressRouter = Router();

const harnessParamsSchema = z.object({ harness: harnessIdSchema });

export function serialiseSubscription(
  view: SubscriptionStateView,
  loggedIn: boolean,
): Subscription {
  return {
    harness: view.harness,
    loggedIn,
    displayName: harnessCapabilities(view.harness).displayName,
    concurrencyNote: harnessCapabilities(view.harness).concurrencyNote,
    enabled: view.enabled,
    maxConcurrent: view.maxConcurrent,
    minPercentLeft: view.minPercentLeft,
    maxAnalysis: view.maxAnalysis,
    maxQuestions: view.maxQuestions,
    planPriceUsdMonthly: view.planPriceUsdMonthly,
    cooldown:
      view.cooldown === null
        ? null
        : {
            until: view.cooldown.until.toISOString(),
            reason: view.cooldown.reason,
            model: view.cooldown.model,
          },
    usage: view.usage === null ? null : (usageToJson(view.usage) as Subscription['usage']),
    leases: view.leases.map((lease) => ({
      id: lease.id,
      kind: lease.kind,
      holder: lease.holder,
      acquiredAt: lease.acquiredAt.toISOString(),
      expiresAt: lease.expiresAt.toISOString(),
    })),
  };
}

// The wire shape, with whether this environment holds the plan's login (D5
// rule 1) — the fact, never the login.
async function wire(view: SubscriptionStateView): Promise<Subscription> {
  return serialiseSubscription(view, await hasSubscriptionLogin(view.harness));
}

async function subscriptionOr404(harness: HarnessId): Promise<SubscriptionStateView> {
  const view = await getSubscriptionStore().get(harness);
  if (view === null) throw notFound('Subscription', harness);
  return view;
}

// Every subscription of this environment, as the page and the ops bots read it
// (_plans/cr-retro/hermes-bot-platform.md, 4.1).
export async function listSubscriptions(): Promise<Subscription[]> {
  const subscriptions = await getSubscriptionStore().list();
  return Promise.all(subscriptions.map((view) => wire(view)));
}

subscriptionsRouter.get('/', async (_req, res) => {
  res.json({ data: await listSubscriptions() });
});

// How long the month's figures wait on the rates before saying "rates unavailable" for savings.
const RATES_TIMEOUT_MS = 2000;

// A plan's month (tokens-and-cost-everywhere 6.3–6.5): each plan's value against its current
// price and each model's $ per 1M tokens, cache-hit rate and savings at current rates — the
// published view's rows (`IPlanMonths`), every plan the store lists, the current effective rates.
// A failed view read is an error, never an empty month; a failed rates read leaves every figure
// but savings, which read "rates unavailable".
export async function readPlanFigures(month: string): Promise<PlanFigures> {
  const [subscriptions, rows] = await Promise.all([
    getSubscriptionStore().list(),
    getPlanMonths().readMonth(month),
  ]);
  const models = [...new Set(rows.flatMap((r) => (r.model === null ? [] : [r.model])))];
  const rates = await getModelRates()
    .ratesFor(models, { timeoutMs: RATES_TIMEOUT_MS })
    .catch((error: unknown) => {
      getLogger().warn({ month, err: error }, 'plan_figures.rates_read_failed');
      return { ok: false as const, reason: 'store_failed' as const };
    });
  if (!rates.ok)
    getLogger().warn({ month, reason: rates.reason }, 'plan_figures.rates_unavailable');
  return planFiguresOf(
    month,
    subscriptions.map((s) => ({
      subscription: s.harness,
      planPriceUsdMonthly: s.planPriceUsdMonthly,
    })),
    rows,
    rates,
  );
}

// Before `/:harness`, which would take `figures` for a harness.
subscriptionsRouter.get('/figures', validate({ query: planMonthQuerySchema }), async (req, res) => {
  const { month } = req.query as PlanMonthQuery;
  res.json({ data: await readPlanFigures(month ?? monthOf(new Date())) });
});

subscriptionsRouter.get(
  '/:harness',
  validate({ params: harnessParamsSchema }),
  async (req, res) => {
    const { harness } = req.params as { harness: HarnessId };
    res.json({ data: await wire(await subscriptionOr404(harness)) });
  },
);

export async function changeSubscription(
  harness: HarnessId,
  body: UpdateSubscriptionBody,
): Promise<Subscription> {
  await subscriptionOr404(harness);
  const updated = await getSubscriptionStore().updateSettings(harness, {
    ...(body.enabled !== undefined && { enabled: body.enabled }),
    ...(body.maxConcurrent !== undefined && { maxConcurrent: body.maxConcurrent }),
    ...(body.minPercentLeft !== undefined && { minPercentLeft: body.minPercentLeft }),
    ...(body.maxAnalysis !== undefined && { maxAnalysis: body.maxAnalysis }),
    ...(body.maxQuestions !== undefined && { maxQuestions: body.maxQuestions }),
    ...(body.planPriceUsdMonthly !== undefined && {
      planPriceUsdMonthly: body.planPriceUsdMonthly,
    }),
  });
  getLogger().info({ harness, ...body }, 'subscription.settings_changed');
  return wire(updated);
}

subscriptionsRouter.patch(
  '/:harness',
  validate({ params: harnessParamsSchema, body: updateSubscriptionBodySchema }),
  async (req, res) => {
    const { harness } = req.params as { harness: HarnessId };
    res.json({ data: await changeSubscription(harness, req.body as UpdateSubscriptionBody) });
  },
);

export async function clearSubscriptionCooldown(harness: HarnessId): Promise<Subscription> {
  const before = await subscriptionOr404(harness);
  // A refused login comes back only once there is one again (D7): the check
  // is the harness's own (`hasLogin`). `pnpm harness:smoke -- --harness
  // <id>` proves the login works end to end.
  if (before.cooldown?.reason === 'needs_login' && !(await hasSubscriptionLogin(harness))) {
    throw conflict(
      `${harnessCapabilities(harness).displayName} has no login in this environment yet: log in first, then clear the cooldown.`,
    );
  }
  await getSubscriptionStore().clearCooldown(harness);
  getLogger().info(
    { harness, cleared: before.cooldown?.reason ?? null },
    'subscription.cooldown_cleared',
  );
  return wire(await subscriptionOr404(harness));
}

subscriptionsRouter.post(
  '/:harness/clear-cooldown',
  validate({ params: harnessParamsSchema }),
  async (req, res) => {
    const { harness } = req.params as { harness: HarnessId };
    res.json({ data: await clearSubscriptionCooldown(harness) });
  },
);

// Reads the plan's usage now, where the harness has a way to ask (Codex), under
// a `usage_probe` lease: a probe may refresh the login, which must not race a
// run (D8). A subscription busy to its limit answers 409 rather than waiting.
export async function refreshSubscriptionUsage(
  harness: HarnessId,
  by: string,
): Promise<Subscription> {
  await subscriptionOr404(harness);
  const probe = getSubscriptionUsageProbe(harness);
  const name = harnessCapabilities(harness).displayName;
  if (probe === null) {
    throw conflict(`${name} does not report its usage on demand; its runs report it.`);
  }
  const store = getSubscriptionStore();
  const lease = await store.acquireLease(harness, {
    kind: 'usage_probe',
    holder: `refresh:${by}`,
    ttlMs: LEASE_TTL_MS,
  });
  if (lease === null) {
    throw conflict(`${name} is busy to its limit: refresh again when a run has finished.`);
  }
  try {
    const usage = await probe.read().catch((error: unknown) => {
      throw new HttpError(
        502,
        'USAGE_NOT_READ',
        `${name} did not report its usage: ${String(error)}`,
        undefined,
        { cause: error },
      );
    });
    await store.recordUsage(harness, usage);
  } finally {
    await store.releaseLease(lease.id);
  }
  return wire(await subscriptionOr404(harness));
}

subscriptionsRouter.post(
  '/:harness/refresh-usage',
  validate({ params: harnessParamsSchema }),
  async (req, res) => {
    const { harness } = req.params as { harness: HarnessId };
    res.json({ data: await refreshSubscriptionUsage(harness, actorId(actorOf(req))) });
  },
);

export async function releaseSubscriptionLeases(harness: HarnessId): Promise<Subscription> {
  await subscriptionOr404(harness);
  await getSubscriptionStore().clearLeases(harness);
  getLogger().info({ harness }, 'subscription.leases_cleared');
  return wire(await subscriptionOr404(harness));
}

subscriptionsRouter.delete(
  '/:harness/leases',
  validate({ params: harnessParamsSchema }),
  async (req, res) => {
    const { harness } = req.params as { harness: HarnessId };
    res.json({ data: await releaseSubscriptionLeases(harness) });
  },
);
