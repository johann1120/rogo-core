CREATE TABLE "product"."ticket_triage_failures" (
    "connection_id" UUID NOT NULL,
    "ticket_id" VARCHAR(40) NOT NULL,
    "attempts" INTEGER NOT NULL,
    "last_failure" VARCHAR(80) NOT NULL,
    "first_failed_at" TIMESTAMPTZ NOT NULL,
    "last_failed_at" TIMESTAMPTZ NOT NULL,
    "given_up_at" TIMESTAMPTZ,
    "label_written" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ticket_triage_failures_pkey" PRIMARY KEY ("connection_id","ticket_id")
);

CREATE INDEX "ticket_triage_failures_given_up_at_idx" ON "product"."ticket_triage_failures"("given_up_at");

ALTER TABLE "product"."ticket_triage_failures" ADD CONSTRAINT "ticket_triage_failures_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "product"."ticket_board_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
