ALTER TABLE "agent_execution"."conversations" ADD COLUMN "name" VARCHAR(80);
ALTER TABLE "agent_execution"."conversations" ADD COLUMN "pinned_at" TIMESTAMPTZ;
