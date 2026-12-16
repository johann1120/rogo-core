/*
  Warnings:

  - You are about to drop the column `name` on the `agents` table. All the data in the column will be lost.

*/
-- NOTE: same Prisma-diff artifact as 20260909023410_agent_absorbs_profile —
-- deliberately NOT dropping "cr_similarity_index_embedding_idx" (real
-- pgvector HNSW index, hand-written, unrepresentable in schema.prisma).

-- schema.prisma has carried no `name` column on Agent since
-- admin-ui-execution-and-defaults Phase 10 (a name is computed on read from
-- the row's own attributes), but no migration ever actually dropped the
-- column the init migration created — every dev database drifted past this
-- via `db push`/manual edits without ever producing the migration file, so
-- it never failed until a genuinely fresh `prisma migrate deploy` (the first
-- real prod deploy) tried to insert an agent row with no value for a NOT
-- NULL column the current Prisma Client doesn't even know exists.
-- `IF EXISTS` on both statements: a dev database that drifted past this via
-- `db push` (see above) already has neither the index nor the column — a
-- literal `DROP` on either fails P3009 there while a genuinely fresh
-- database (prod's first deploy) still needs both dropped. Idempotent on
-- both, never a no-op turned into a hard failure.
-- DropIndex
DROP INDEX IF EXISTS "agents_name_key";

-- AlterTable
ALTER TABLE "agents" DROP COLUMN IF EXISTS "name";
