-- Ticket boards (_plans/monday-ticket-triage.md, 1.4): a customer's Tickets and Development board
-- pair, its column ids, its project map and its sealed token. Additive only, with no back-fill:
-- code that does not know the table never reads it, so a rollback reverts the code and keeps the
-- rows.

-- CreateTable
CREATE TABLE "product"."ticket_board_connections" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL DEFAULT 'monday',
    "tickets_board_id" VARCHAR(40) NOT NULL,
    "development_board_id" VARCHAR(40) NOT NULL,
    "columns" JSONB NOT NULL,
    "type_labels" JSONB NOT NULL,
    "projects" JSONB NOT NULL,
    "token_sealed" TEXT,
    "system_id" UUID NOT NULL,
    "triage_from" TIMESTAMPTZ NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ticket_board_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ticket_board_connections_key" ON "product"."ticket_board_connections"("customer_id", "provider", "tickets_board_id");

-- CreateIndex
CREATE INDEX "ticket_board_connections_enabled_idx" ON "product"."ticket_board_connections"("enabled");
