/*
  Warnings:

  - You are about to drop the column `profile_id` on the `activity_agents` table. All the data in the column will be lost.

*/
-- NOTE: Prisma's diff engine wanted to also `DROP INDEX
-- "cr_similarity_index_embedding_idx"` here — that index is real (pgvector
-- HNSW, hand-written in the init migration because Prisma cannot emit it;
-- see 20260904000000_init/migration.sql) and unrelated to this migration.
-- Deliberately NOT dropping it; the schema/DB will keep "drifting" on this
-- one index on every future `prisma migrate dev` for the same reason.

-- AlterTable
ALTER TABLE "activity_agents" DROP COLUMN "profile_id";

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "auth_mode" VARCHAR(50),
ADD COLUMN     "effort" VARCHAR(20),
ADD COLUMN     "harness" VARCHAR(50),
ADD COLUMN     "max_budget_usd" DECIMAL(10,2),
ADD COLUMN     "max_turns" INTEGER,
ADD COLUMN     "mode" VARCHAR(50),
ADD COLUMN     "model" VARCHAR(255),
ADD COLUMN     "permission_mode" VARCHAR(50),
ADD COLUMN     "task_budget_tokens" INTEGER;
