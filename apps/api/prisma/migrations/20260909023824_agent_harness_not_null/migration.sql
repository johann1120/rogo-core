/*
  Warnings:

  - Made the column `harness` on table `agents` required. This step will fail if there are existing NULL values in that column.

*/
-- NOTE: same Prisma-diff artifact as 20260909023410_agent_absorbs_profile —
-- deliberately NOT dropping "cr_similarity_index_embedding_idx" (real
-- pgvector HNSW index, hand-written, unrepresentable in schema.prisma).

-- Backfill required before the NOT NULL constraint: the previous migration
-- added "harness" nullable with no default, so every row that existed before
-- Phase 10 (admin-ui-execution-and-defaults) still has NULL here. 'none' is
-- the documented no-harness value (see schema.prisma), so it is the correct
-- default for a row `prisma/seed.ts` does not immediately re-populate with
-- its real harness right after this migration runs. Without this UPDATE,
-- `migrate deploy` fails outright on any database that was not manually
-- backfilled first (caught on the isolated e2e stack: Postgres 23502 "column
-- harness of relation agents contains null values").
UPDATE "agents" SET "harness" = 'none' WHERE "harness" IS NULL;

-- AlterTable
ALTER TABLE "agents" ALTER COLUMN "harness" SET NOT NULL,
ALTER COLUMN "harness" SET DEFAULT 'none';
