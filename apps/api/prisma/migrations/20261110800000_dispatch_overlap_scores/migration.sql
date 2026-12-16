-- Paid overlap judgements are Dispatcher's records, not CR facts. All external ids are plain.
CREATE TABLE "dispatch"."dispatch_overlap_score_budget" (
  "customer_id" UUID NOT NULL,
  "day" DATE NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  CONSTRAINT "dispatch_overlap_score_budget_pkey" PRIMARY KEY ("customer_id", "day")
);
CREATE TABLE "dispatch"."dispatch_overlap_scores" (
  "id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "repository_id" UUID NOT NULL,
  "pair_key" VARCHAR(100) NOT NULL,
  "left_change_request_id" UUID NOT NULL,
  "right_change_request_id" UUID NOT NULL,
  "evidence_digest" VARCHAR(64) NOT NULL,
  "degree" SMALLINT NOT NULL CHECK ("degree" BETWEEN 1 AND 5),
  "reason" VARCHAR(200) NOT NULL,
  "ask_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "merge_change_request_id" UUID,
  "merge_sha" TEXT,
  "conflict" BOOLEAN,
  "outcome_at" TIMESTAMPTZ,
  CONSTRAINT "dispatch_overlap_scores_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dispatch_overlap_scores_distinct_pair" CHECK ("left_change_request_id" <> "right_change_request_id"),
  CONSTRAINT "dispatch_overlap_scores_outcome_complete" CHECK (
    ("outcome_at" IS NULL AND "merge_change_request_id" IS NULL AND "merge_sha" IS NULL AND "conflict" IS NULL)
    OR ("outcome_at" IS NOT NULL AND "merge_change_request_id" IS NOT NULL AND "merge_sha" IS NOT NULL AND "conflict" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "dispatch_overlap_scores_pair_key_evidence_digest_key" ON "dispatch"."dispatch_overlap_scores"("pair_key", "evidence_digest");
CREATE INDEX "dispatch_overlap_scores_customer_id_created_at_idx" ON "dispatch"."dispatch_overlap_scores"("customer_id", "created_at");
CREATE INDEX "dispatch_overlap_scores_left_change_request_id_idx" ON "dispatch"."dispatch_overlap_scores"("left_change_request_id");
CREATE INDEX "dispatch_overlap_scores_right_change_request_id_idx" ON "dispatch"."dispatch_overlap_scores"("right_change_request_id");
