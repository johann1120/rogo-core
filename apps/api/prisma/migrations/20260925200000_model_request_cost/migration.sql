-- pipeline-efficiency #15 — what each model request cost.
--
-- `cost_usd`: priced after the run by the request's route, never by the
-- harness. The same three facts and scale as `agent_sessions.api_cost_usd`:
--   a number  what the request cost
--   0         genuinely free — an unauthenticated route (Ollama on ml01)
--   NULL      billed, amount unknown — and every row from before this column
-- `cost_source`: `charged` (the provider's own record of the charge) or
-- `estimated` (the tokens at the route's published rates); NULL when the cost
-- is unpriced or a free route's 0.
--
-- Generated with `prisma migrate diff --from-schema <schema before> --to-schema
-- prisma/schema.prisma --script`.
-- AlterTable
ALTER TABLE "model_requests" ADD COLUMN     "cost_source" VARCHAR(20),
ADD COLUMN     "cost_usd" DECIMAL(14,10);
