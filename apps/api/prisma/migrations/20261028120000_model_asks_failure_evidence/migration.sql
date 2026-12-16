-- A failed ask keeps what it was decided on, and an ask names its change request
-- (_plans/run-logging/run-logging-and-error-handling.md, 2.6).
--
-- `model_asks.schema_errors`: `[{ reply, errors }]`, each reply that did not fit the schema and
-- why — what was sent back to the model. Kept whatever CAPTURE_AGENT_CONTENT says: it is not model
-- content. The existing `reply` column now also keeps a failed ask's last reply, bounded and
-- secret-scrubbed, when CAPTURE_AGENT_CONTENT is off.
--
-- `model_asks.change_request_id`: the change request the question was about; null when none.
-- Rows from before stay NULL.

ALTER TABLE "models"."model_asks" ADD COLUMN "change_request_id" UUID,
ADD COLUMN "schema_errors" JSONB;

CREATE INDEX "model_asks_change_request_id_idx" ON "models"."model_asks"("change_request_id");
