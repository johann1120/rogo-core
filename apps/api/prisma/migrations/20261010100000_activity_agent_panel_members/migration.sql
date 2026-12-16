-- A review panel's members (_plans/review-panels.md, Phase 2, 2.1). An `activity_agents` row with
-- two or more members is a panel and its `agent_id` is the consolidator; a row with none is one
-- agent, as every row is today. One member row per member, in its order on the row (`position`
-- 0-based: 0 is member m1).
--
-- The members go with their row (ON DELETE CASCADE): replacing or clearing an assignment, or a
-- change request's pins, takes its panel with it. A member's agent cannot be deleted while it sits
-- on a panel (ON DELETE RESTRICT) — the agents route refuses first, since `countUsage` counts
-- member rows. One agent sits on a row at most once; one position holds one member.
--
-- Nothing is backfilled: every existing row stays a single agent.
--
-- Generated with `prisma migrate diff --from-schema <schema before> --to-schema
-- prisma/schema.prisma --script`. The CHECK at the end is written by hand: Prisma does not model
-- it and ignores it when it diffs.

-- CreateTable
CREATE TABLE "activity_agent_panel_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "activity_agent_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "agent_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_agent_panel_members_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activity_agent_panel_members_agent_id_idx" ON "activity_agent_panel_members"("agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "activity_agent_panel_members_activity_agent_id_position_key" ON "activity_agent_panel_members"("activity_agent_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "activity_agent_panel_members_activity_agent_id_agent_id_key" ON "activity_agent_panel_members"("activity_agent_id", "agent_id");

-- AddForeignKey
ALTER TABLE "activity_agent_panel_members" ADD CONSTRAINT "activity_agent_panel_members_activity_agent_id_fkey" FOREIGN KEY ("activity_agent_id") REFERENCES "activity_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agent_panel_members" ADD CONSTRAINT "activity_agent_panel_members_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A position is an index into the row's members.
ALTER TABLE "activity_agent_panel_members" ADD CONSTRAINT "activity_agent_panel_members_position_check"
  CHECK ("position" >= 0);
