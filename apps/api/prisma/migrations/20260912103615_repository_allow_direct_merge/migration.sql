-- DropIndex
DROP INDEX "cr_similarity_index_embedding_idx";

-- AlterTable
ALTER TABLE "repositories" ADD COLUMN     "allow_direct_merge" BOOLEAN NOT NULL DEFAULT true;
