-- Target chat (_plans/target-chat-and-attachments.md, 3.1, 3.2).
--
-- Schema `target_chat`: a person's conversation with a model about a target (a form draft today),
-- the proposals the model made in it and a person's decision on each proposed field — one per
-- proposal and field. A conversation is closed with its panel or when idle; the idle sweep runs
-- one pass at a time under the lease row in `settings`. Customer, agent and owner ids are plain
-- ids.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "target_chat";

-- CreateTable
CREATE TABLE "target_chat"."conversations" (
    "id" UUID NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "ref" JSONB NOT NULL,
    "customer_id" UUID NOT NULL,
    "opened_by" VARCHAR(255) NOT NULL,
    "activity_type" VARCHAR(100) NOT NULL,
    "agent_id" UUID NOT NULL,
    "descriptor" JSONB,
    "descriptor_version" INTEGER,
    "session_key" VARCHAR(255) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'open',
    "session_open" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "target_chat"."proposals" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "changes" JSONB NOT NULL,
    "rationale" TEXT NOT NULL,
    "descriptor_version" INTEGER,
    "seen" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seq" BIGSERIAL NOT NULL,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "target_chat"."decisions" (
    "proposal_id" UUID NOT NULL,
    "field" VARCHAR(64) NOT NULL,
    "outcome" VARCHAR(20) NOT NULL,
    "value" JSONB,
    "decided_by" VARCHAR(255) NOT NULL,
    "decided_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "decisions_pkey" PRIMARY KEY ("proposal_id","field")
);

-- CreateTable
CREATE TABLE "target_chat"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "conversations_session_key_key" ON "target_chat"."conversations"("session_key");

-- CreateIndex
CREATE INDEX "conversations_state_last_activity_at_idx" ON "target_chat"."conversations"("state", "last_activity_at");

-- CreateIndex
CREATE INDEX "proposals_conversation_id_seq_idx" ON "target_chat"."proposals"("conversation_id", "seq");

-- AddForeignKey
ALTER TABLE "target_chat"."proposals" ADD CONSTRAINT "proposals_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "target_chat"."conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "target_chat"."decisions" ADD CONSTRAINT "decisions_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "target_chat"."proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
