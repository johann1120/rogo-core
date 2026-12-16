-- _plans/intake-reruns-and-ask-about-intake.md, Phase 3 (decision 2): the owner's shape is the
-- decision `D-shape`. One the analyst recorded from the owner's words keeps the owner revision it
-- was based on; a submit after the owner wrote again is refused. Null for every other decision.
ALTER TABLE "change_requests"."decisions" ADD COLUMN "based_on_revision" INTEGER;
