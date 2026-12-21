-- Ticket triage (_plans/monday-ticket-triage.md, 2.4): one row per ticket of a connection, with its
-- state, its planned operations and what it created. Additive only, with no back-fill: code that
-- does not know the table never reads it, so a rollback reverts the code and keeps the rows.

-- CreateTable
CREATE TABLE "product"."ticket_triage" (
    "connection_id" UUID NOT NULL,
    "ticket_id" VARCHAR(40) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "open_work" BOOLEAN NOT NULL DEFAULT false,
    "proposal_ids" TEXT[],
    "work_item_ids" TEXT[],
    "doc" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ticket_triage_pkey" PRIMARY KEY ("connection_id","ticket_id")
);

-- CreateIndex
CREATE INDEX "ticket_triage_connection_id_state_idx" ON "product"."ticket_triage"("connection_id", "state");

-- CreateIndex
CREATE INDEX "ticket_triage_connection_id_open_work_idx" ON "product"."ticket_triage"("connection_id", "open_work");

-- CreateIndex
CREATE INDEX "ticket_triage_proposal_ids_idx" ON "product"."ticket_triage" USING GIN ("proposal_ids");

-- CreateIndex
CREATE INDEX "ticket_triage_work_item_ids_idx" ON "product"."ticket_triage" USING GIN ("work_item_ids");

-- AddForeignKey
ALTER TABLE "product"."ticket_triage" ADD CONSTRAINT "ticket_triage_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "product"."ticket_board_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
