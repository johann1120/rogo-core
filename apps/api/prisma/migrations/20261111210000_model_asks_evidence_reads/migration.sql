-- NULL means this question had no evidence tools (including all historic asks).
ALTER TABLE "models"."model_asks"
  ADD COLUMN "tool_calls" INTEGER,
  ADD COLUMN "parts_read" JSONB;
