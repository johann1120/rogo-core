-- Session usage columns (CR-17, D4): the cached share of a session's input tokens, and the auth
-- mode its link reached the model with, so every reader of a session's cost can split it into
-- charged and estimated by its recorded route, and say how much of its input a cache served.
--
-- Additive only, with no default, no back-fill and no down migration: an existing row keeps NULL
-- in both — "not reported / recorded before", which readers treat as unknown, never as a measured
-- 0 or a route. Code that does not know the columns never selects them, so a rollback reverts the
-- code and keeps the columns and their values. ADD COLUMN ... NULL with no default only rewrites
-- the catalog, so its lock is brief.
--
-- One transaction (Prisma runs the file in the migration's own): a failure leaves neither column
-- behind, and the failed `_prisma_migrations` record is resolved as `_docs/deploy.md`, "A failed
-- migration", says, before the next container start applies it.
--
-- Written by hand on top of Prisma's DDL — keep it when the schema is ever re-baselined: the CHECK
-- constraint on auth_mode's three values, which Prisma does not model.

-- AlterTable
ALTER TABLE "agent_execution"."agent_sessions" ADD COLUMN     "tokens_cached_input" INTEGER,
ADD COLUMN     "auth_mode" VARCHAR(16);

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "agent_execution"."agent_sessions" ADD CONSTRAINT "agent_sessions_auth_mode_known"
  CHECK ("auth_mode" IS NULL OR "auth_mode" IN ('subscription', 'api_key', 'none'));
