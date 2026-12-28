// Subscriptions on the wire (_plans/subscription-fallback/design.md, D1, D11):
// the operator's own plans on the harnesses that reach their vendor themselves
// (Claude Code, Codex, Grok), one row per harness per environment.

import { z } from 'zod';

import { harnessIdSchema } from '../agent-execution/agent.js';
import { usageSummarySchema } from '../shared/usage-summary.js';

export const cooldownReasonSchema = z.enum([
  'exhausted',
  'rate_limited',
  'unavailable',
  'needs_login',
]);
export type CooldownReason = z.infer<typeof cooldownReasonSchema>;

export const leaseKindSchema = z.enum([
  'headless',
  'text',
  'usage_probe',
  'analysis',
  'judge',
  'question',
]);
export type LeaseKind = z.infer<typeof leaseKindSchema>;

export const usageWindowSchema = z.object({
  name: z.string(),
  // Of the window, 0–100.
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
  // When the window counts one model only.
  model: z.string().optional(),
});
export type UsageWindowWire = z.infer<typeof usageWindowSchema>;

export const usageSnapshotSchema = z.object({
  windows: z.array(usageWindowSchema),
  source: z.string(),
  observedAt: z.string(),
  // Paid usage beyond the plan is in use (Q12).
  overage: z.boolean().optional(),
});
export type UsageSnapshotWire = z.infer<typeof usageSnapshotSchema>;

export const subscriptionLeaseSchema = z.object({
  id: z.string(),
  kind: leaseKindSchema,
  // The activity record a headless run works, or a call id.
  holder: z.string(),
  acquiredAt: z.string(),
  expiresAt: z.string(),
});
export type SubscriptionLeaseWire = z.infer<typeof subscriptionLeaseSchema>;

export const subscriptionSchema = z.object({
  harness: harnessIdSchema,
  displayName: z.string(),
  // Why more than one run at a time is a risk on this harness, from its
  // declaration (D11); shown while max concurrent is above 1. Null: none.
  concurrencyNote: z.string().nullable(),
  // Whether this environment holds the plan's login (D5 rule 1) — never the
  // login itself. A subscription without one is passed over.
  loggedIn: z.boolean(),
  enabled: z.boolean(),
  maxConcurrent: z.number().int(),
  minPercentLeft: z.number().int(),
  // Model analyses of runs at once, counted apart from `maxConcurrent`
  // (_plans/cr-retro/run-analysis-service.md, 6.7).
  maxAnalysis: z.number().int(),
  maxQuestions: z.number().int(),
  // What the plan costs a month in USD, as an admin set it (tokens-and-cost-everywhere 6.2). Null:
  // no price set (a 0 reads the same).
  planPriceUsdMonthly: z.number().nonnegative().nullable(),
  cooldown: z
    .object({ until: z.string(), reason: cooldownReasonSchema, model: z.string().nullable() })
    .nullable(),
  usage: usageSnapshotSchema.nullable(),
  leases: z.array(subscriptionLeaseSchema),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

// The most runs a subscription takes at once in one environment.
export const MAX_SUBSCRIPTION_CONCURRENT = 16;

// The most a plan's monthly price may be set to, in USD (6.2): a typo guard, not a business rule.
export const MAX_PLAN_PRICE_USD = 100_000;

// A plan's monthly price as an admin types it: USD from 0 to MAX_PLAN_PRICE_USD, to the cent.
export const planPriceUsdSchema = z
  .number()
  .min(0)
  .max(MAX_PLAN_PRICE_USD)
  .refine((usd) => Math.abs(Math.round(usd * 100) - usd * 100) < 1e-6, {
    message: 'A price is in whole cents.',
  });

export const updateSubscriptionBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    maxConcurrent: z.number().int().min(1).max(MAX_SUBSCRIPTION_CONCURRENT).optional(),
    minPercentLeft: z.number().int().min(0).max(100).optional(),
    maxAnalysis: z.number().int().min(0).max(MAX_SUBSCRIPTION_CONCURRENT).optional(),
    maxQuestions: z.number().int().min(0).max(MAX_SUBSCRIPTION_CONCURRENT).optional(),
    // A price sets it, null clears it, absent keeps it.
    planPriceUsdMonthly: planPriceUsdSchema.nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Change at least one setting.' });
export type UpdateSubscriptionBody = z.infer<typeof updateSubscriptionBodySchema>;

// ── A plan's month (tokens-and-cost-everywhere 6.3–6.5) ─────────────────────────────────────────
// What each plan delivered in one calendar month (UTC) against its price, and what each model
// gives per dollar and how much its cache saves. Every $ is API-equivalent at list price — what
// the work would have cost on a key, never what the plan billed. Read from the published
// `run_insights.v_plan_month` (the same rows Grafana reads); savings are added by the api from
// the current effective rates.

export const planMonthQuerySchema = z.object({
  // `YYYY-MM`; absent: the current UTC month.
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month is YYYY-MM.')
    .optional(),
});
export type PlanMonthQuery = z.infer<typeof planMonthQuerySchema>;

const figureCount = z.number().int().nonnegative();

// What a set of sessions spent, as both tables show it: how many, how many still running, and the
// one usage shape every $ travels in (`UsageSummary`: every $ here is an estimate, API-equivalent;
// unpriced sessions counted with their known part as a lower bound; tokens with the cache unknown
// kept unknown).
const planMonthSpendShape = {
  sessions: figureCount,
  runningSessions: figureCount,
  usage: usageSummarySchema,
};

export const planSavingsSchema = z.object({
  // `known`: cached tokens × (prompt − cache-read rate) at the current rates; `not_known`: no rate
  // for the model, no cache-read rate, or no cache reported; `rates_unavailable`: the rates could
  // not be read.
  status: z.enum(['known', 'not_known', 'rates_unavailable']),
  usd: z.number().nonnegative().nullable(),
});
export type PlanSavings = z.infer<typeof planSavingsSchema>;

export const planModelFigureSchema = z.object({
  // The model that answered; null when the sessions named none.
  model: z.string().nullable(),
  ...planMonthSpendShape,
  // API-equivalent $ per 1M tokens (input, cache included, + output) over the priced sessions;
  // null when none was priced.
  usdPerMillionTokens: z.number().nonnegative().nullable(),
  // Known cached ÷ input of the sessions whose cache is known; null when none is.
  cacheHitRate: z.number().min(0).max(1).nullable(),
  savings: planSavingsSchema,
});
export type PlanModelFigure = z.infer<typeof planModelFigureSchema>;

export const planFigureSchema = z.object({
  subscription: harnessIdSchema,
  // The plan's current price; null (or 0): no price set.
  planPriceUsdMonthly: z.number().nonnegative().nullable(),
  ...planMonthSpendShape,
  // What is known of the month's API-equivalent $ ÷ the current price; null with no price set.
  planValue: z.number().nonnegative().nullable(),
  // Some of the month's sessions are unpriced or still running: the value is at least this.
  planValueLowerBound: z.boolean(),
  models: z.array(planModelFigureSchema),
});
export type PlanFigure = z.infer<typeof planFigureSchema>;

export const planFiguresSchema = z.object({
  month: z.string(),
  plans: z.array(planFigureSchema),
  // Every plan's sessions, by model.
  models: z.array(planModelFigureSchema),
});
export type PlanFigures = z.infer<typeof planFiguresSchema>;
