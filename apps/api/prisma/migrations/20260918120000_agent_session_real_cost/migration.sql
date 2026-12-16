-- agent_sessions.api_cost_usd can now say "not priced"
--
-- Three facts, where the column previously held two:
--   a number  the provider billed this and reported it
--   0         genuinely free — a local, unauthenticated endpoint
--   NULL      billed, and the provider did not say how much
--
-- `NOT NULL DEFAULT 0` could not express the third, so every dsh run recorded
-- a free run it had in fact paid for. Widening from DECIMAL(10,6) matters for
-- the same reason one scale down: a cheap turn costs ~0.0000118 USD, which
-- rounds to 0.000000 at six decimals.

ALTER TABLE "agent_sessions"
  ALTER COLUMN "api_cost_usd" DROP DEFAULT,
  ALTER COLUMN "api_cost_usd" DROP NOT NULL,
  ALTER COLUMN "api_cost_usd" TYPE DECIMAL(14,10);

-- The model that ANSWERED, when a gateway preset's fallback chain took the
-- turn instead of the id that was asked for.
ALTER TABLE "agent_sessions"
  ADD COLUMN "answered_model" VARCHAR(100);

-- Backfill: every historic dsh row stored a literal 0 that meant "we never
-- looked", not "free". Left as 0 it would read as free spend the first time
-- anyone sums the history. Claude Code rows are untouched — their zeros, and
-- their non-zeros, came from the SDK and are real.
UPDATE "agent_sessions" s
   SET "api_cost_usd" = NULL
  FROM "agents" a
 WHERE a."id" = s."agent_id"
   AND a."harness" = 'dsh'
   AND s."api_cost_usd" = 0;
