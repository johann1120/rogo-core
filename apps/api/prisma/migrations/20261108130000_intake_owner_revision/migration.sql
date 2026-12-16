-- _plans/intake-reruns-and-ask-about-intake.md, 1.7: the owner-write revision an intake has taken,
-- and the one each submitted proposal was written against. Submit and approve compare them.
ALTER TABLE "change_requests"."intakes" ADD COLUMN "owner_revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "change_requests"."proposals" ADD COLUMN "consumed_revision" INTEGER;
