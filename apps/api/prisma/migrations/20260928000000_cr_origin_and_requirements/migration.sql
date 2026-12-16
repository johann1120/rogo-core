-- A change request made from an intake result
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4c).
--
-- `requirements`: a draft no longer has a branch until it starts, so its brief
-- is kept on the row and written to `requirements.md` at start.
-- `origin_key`: which creation made the CR (`cr-intake:<intakeId>:C1`); unique,
-- so creating the same CR twice finds the first. Both null on every existing
-- row: nothing is backfilled.

-- AlterTable
ALTER TABLE "change_requests" ADD COLUMN     "origin_key" VARCHAR(200),
ADD COLUMN     "requirements" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "change_requests_origin_key_key" ON "change_requests"("origin_key");
