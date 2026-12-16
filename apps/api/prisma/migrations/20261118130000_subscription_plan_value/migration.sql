-- What admins can act on (tokens-and-cost-everywhere, phase 6): which subscription a session's
-- spend counts against, what each plan costs a month, and one published view of a plan's month
-- that the subscriptions page and Grafana both read.
--
-- 6.1 `agent_sessions.subscription_id` — the subscription (keyed by its harness) the session's link
-- ran on, when it ran on a plan (`sessionSubscriptionOf`): stamped by the subscription gate when it
-- takes a lease, re-stamped on failover, written at start by an opener that already knows the link.
-- No foreign key (a subscription row removed must not erase usage), no default, no back-fill: an
-- old row stays NULL — unknown, never a guess. Indexed with started_at, the month's read.
--
-- 6.2 `subscriptions.plan_price_usd_monthly` — what an admin says the plan costs a month. NULL and
-- 0 both read "no price set"; no history: a month's value divides by today's price.
--
-- Additive only, with no default and no back-fill: code that does not know the columns never
-- selects them, so a rollback reverts the code and keeps the columns and their values.

-- AlterTable
ALTER TABLE "agent_execution"."agent_sessions" ADD COLUMN     "subscription_id" VARCHAR(50);

-- AlterTable
ALTER TABLE "models"."subscriptions" ADD COLUMN     "plan_price_usd_monthly" DECIMAL(10,2);

-- CreateIndex
CREATE INDEX "agent_sessions_subscription_id_started_at_idx" ON "agent_execution"."agent_sessions"("subscription_id", "started_at");

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "models"."subscriptions" ADD CONSTRAINT "subscriptions_plan_price_known"
  CHECK ("plan_price_usd_monthly" IS NULL OR "plan_price_usd_monthly" BETWEEN 0 AND 100000);

-- 6.3 / 6.5 `run_insights.v_plan_month` — one row per calendar month (UTC), subscription and model
-- over the sessions stamped with a subscription, each session once, in the month its own
-- `started_at` falls in (never by audit seal time; unfinished and non-CR sessions included). The
-- subscriptions page (through the api) and Grafana read the same rows; Grafana reads only this
-- view, never `models.subscriptions` or the session tables behind it.
--
-- It restates the subscription case of `sessionCostOf` (models/core/domain/session-cost.ts): a
-- stamped session ran on its plan, so its whole priced total is an estimate (API-equivalent, list
-- price); an unpriced one is counted, with its priced requests as what is known of it; its cache is
-- its own count when it reported a valid one, else its requests' sum when it has any, else unknown
-- — never a 0 nobody measured. A session's requests are summed per session (LATERAL) before the
-- join, so no total is multiplied. It carries the plan's current price and no rates: savings are
-- computed in the api from the current effective rates.
CREATE VIEW run_insights.v_plan_month AS
WITH s AS (
  SELECT (date_trunc('month', a.started_at AT TIME ZONE 'UTC'))::date AS month,
         a.subscription_id,
         COALESCE(a.answered_model, a.model) AS model,
         a.status,
         a.api_cost_usd,
         a.tokens_input,
         a.tokens_output,
         CASE
           WHEN a.tokens_cached_input IS NOT NULL THEN
             CASE WHEN a.tokens_cached_input BETWEEN 0 AND a.tokens_input
                  THEN a.tokens_cached_input END
           WHEN r.requests > 0 AND r.cached BETWEEN 0 AND a.tokens_input THEN r.cached
         END AS cached,
         COALESCE(r.priced_usd, 0) AS requests_priced_usd
  FROM agent_execution.agent_sessions a
  LEFT JOIN LATERAL (
    SELECT count(*) AS requests,
           sum(mr.tokens_cached_input) AS cached,
           sum(mr.cost_usd) AS priced_usd
    FROM agent_execution.model_requests mr
    WHERE mr.agent_session_id = a.id
  ) r ON true
  WHERE a.subscription_id IS NOT NULL
)
SELECT s.month,
       s.subscription_id,
       s.model,
       sub.plan_price_usd_monthly::double precision AS plan_price_usd_monthly,
       count(*)::integer AS sessions,
       (count(*) FILTER (WHERE s.status = 'active'))::integer AS running_sessions,
       (count(*) FILTER (WHERE s.api_cost_usd IS NULL))::integer AS unpriced_sessions,
       COALESCE(sum(s.api_cost_usd), 0)::double precision AS estimated_usd,
       COALESCE(sum(s.requests_priced_usd) FILTER (WHERE s.api_cost_usd IS NULL), 0)::double precision
         AS unpriced_known_usd,
       COALESCE(sum(s.tokens_input), 0)::bigint AS tokens_in,
       COALESCE(sum(s.tokens_output), 0)::bigint AS tokens_out,
       COALESCE(sum(s.cached), 0)::bigint AS tokens_cached,
       COALESCE(sum(s.tokens_input) FILTER (WHERE s.cached IS NOT NULL), 0)::bigint
         AS cache_known_tokens_in,
       (count(*) FILTER (WHERE s.cached IS NULL))::integer AS cache_unknown_sessions,
       COALESCE(sum(s.tokens_input) FILTER (WHERE s.api_cost_usd IS NOT NULL), 0)::bigint
         AS priced_tokens_in,
       COALESCE(sum(s.tokens_output) FILTER (WHERE s.api_cost_usd IS NOT NULL), 0)::bigint
         AS priced_tokens_out
FROM s
LEFT JOIN models.subscriptions sub ON sub.harness = s.subscription_id
GROUP BY s.month, s.subscription_id, s.model, sub.plan_price_usd_monthly;

GRANT SELECT ON run_insights.v_plan_month TO grafana_rogo_ro;
