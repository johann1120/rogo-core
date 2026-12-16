-- The run retrospectives (_plans/cr-retro/run-retrospective-service.md, 4.1). Additive: v1's
-- schema `retrospectives` stays until Phase 9 removes it.
--
-- Schema `run_retrospectives`: a retrospective of a CR's run and the link to its analysis, its
-- follow-up questions in order, bots' proposals, people's decisions (append-only, the latest
-- deciding) and the work items they filed or linked, and the bots' change feed. Plain ids, no
-- foreign keys into other schemas. `retrospectives_since` is the moment this migration ran: no
-- automatic retrospective for a record sealed before it.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "run_retrospectives";

-- CreateTable
CREATE TABLE "run_retrospectives"."retrospectives" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "customer_id" UUID,
    "repository_id" UUID,
    "record_id" UUID NOT NULL,
    "type_id" VARCHAR(80) NOT NULL,
    "trigger" VARCHAR(10) NOT NULL,
    "requested_by_kind" VARCHAR(10) NOT NULL,
    "requested_by_id" VARCHAR(255) NOT NULL,
    "note" TEXT,
    "on_snapshot" BOOLEAN NOT NULL DEFAULT false,
    "checks_analysis_id" UUID,
    "analysis_id" UUID,
    "failure" TEXT,
    "announced_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retrospectives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."follow_ups" (
    "retrospective_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "analysis_id" UUID NOT NULL,
    "conversation_id" UUID,
    "asked_by_kind" VARCHAR(10) NOT NULL,
    "asked_by_id" VARCHAR(255) NOT NULL,
    "announced_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("retrospective_id","seq")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."proposals" (
    "id" UUID NOT NULL,
    "finding_id" UUID NOT NULL,
    "retrospective_id" UUID NOT NULL,
    "customer_id" UUID,
    "proposed_by_system_id" UUID NOT NULL,
    "rationale" TEXT NOT NULL,
    "draft" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."decisions" (
    "id" UUID NOT NULL,
    "finding_id" UUID NOT NULL,
    "retrospective_id" UUID NOT NULL,
    "customer_id" UUID,
    "repository_id" UUID,
    "fingerprint" CHAR(64) NOT NULL,
    "decision" VARCHAR(10) NOT NULL,
    "decided_by" VARCHAR(255) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."decision_work_items" (
    "decision_id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "work_item_ref" VARCHAR(40) NOT NULL,
    "filed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "decision_work_items_pkey" PRIMARY KEY ("decision_id")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."changes" (
    "seq" BIGSERIAL NOT NULL,
    "customer_id" UUID,
    "retrospective_id" UUID NOT NULL,
    "finding_id" UUID,
    "change" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "changes_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "run_retrospectives"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "retrospectives_change_request_id_idx" ON "run_retrospectives"."retrospectives"("change_request_id");

-- CreateIndex
CREATE INDEX "retrospectives_analysis_id_idx" ON "run_retrospectives"."retrospectives"("analysis_id");

-- CreateIndex
CREATE INDEX "retrospectives_announced_at_idx" ON "run_retrospectives"."retrospectives"("announced_at");

-- CreateIndex
CREATE INDEX "follow_ups_announced_at_idx" ON "run_retrospectives"."follow_ups"("announced_at");

-- CreateIndex
CREATE INDEX "proposals_retrospective_id_idx" ON "run_retrospectives"."proposals"("retrospective_id");

-- CreateIndex
CREATE INDEX "proposals_finding_id_idx" ON "run_retrospectives"."proposals"("finding_id");

-- CreateIndex
CREATE INDEX "decisions_finding_id_idx" ON "run_retrospectives"."decisions"("finding_id");

-- CreateIndex
CREATE INDEX "decisions_customer_id_fingerprint_idx" ON "run_retrospectives"."decisions"("customer_id", "fingerprint");

-- CreateIndex
CREATE INDEX "changes_customer_id_seq_idx" ON "run_retrospectives"."changes"("customer_id", "seq");

-- What Prisma does not model: one automatic retrospective per record and type, so the consumer
-- and the backstop are safe to repeat; one accept per finding, so two simultaneous accepts file
-- one work item.
CREATE UNIQUE INDEX "retrospectives_one_automatic" ON "run_retrospectives"."retrospectives"("record_id", "type_id") WHERE "trigger" = 'auto';
CREATE UNIQUE INDEX "decisions_one_accept" ON "run_retrospectives"."decisions"("finding_id") WHERE "decision" = 'accepted';

INSERT INTO "run_retrospectives"."settings" ("key", "value")
VALUES ('retrospectives_since', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

-- The views, the one place this schema reads `run_analysis.findings` (read-only, by plain id).
--
-- Every finding of every retrospective, with the scope its history is kept in: its customer, and
-- its repository for a `target_*` finding.
CREATE VIEW "run_retrospectives"."v_finding_scopes" AS
SELECT f."id" AS "finding_id",
       r."id" AS "retrospective_id",
       r."change_request_id",
       r."customer_id",
       CASE WHEN f."target" LIKE 'target\_%' THEN r."repository_id" END AS "repository_id",
       f."fingerprint",
       f."created_at"
FROM "run_retrospectives"."retrospectives" r
JOIN "run_analysis"."findings" f ON f."analysis_id" = r."analysis_id";

-- A fingerprint's history per scope: the distinct CRs it was found in (snapshots and repeated
-- analyses of one CR count once), first and last seen, the latest decision, the accepted item.
CREATE VIEW "run_retrospectives"."v_fingerprints" AS
SELECT s."customer_id",
       s."repository_id",
       s."fingerprint",
       count(DISTINCT s."change_request_id")::int AS "cr_count",
       min(s."created_at") AS "first_seen",
       max(s."created_at") AS "last_seen",
       latest."decision" AS "latest_decision",
       latest."created_at" AS "latest_decision_at",
       accepted."work_item_id" AS "accepted_work_item_id",
       accepted."work_item_ref" AS "accepted_work_item_ref"
FROM "run_retrospectives"."v_finding_scopes" s
LEFT JOIN LATERAL (
  SELECT d."decision", d."created_at"
  FROM "run_retrospectives"."decisions" d
  WHERE d."customer_id" IS NOT DISTINCT FROM s."customer_id"
    AND d."repository_id" IS NOT DISTINCT FROM s."repository_id"
    AND d."fingerprint" = s."fingerprint"
  ORDER BY d."created_at" DESC, d."id" DESC
  LIMIT 1
) latest ON TRUE
LEFT JOIN LATERAL (
  SELECT l."work_item_id", l."work_item_ref"
  FROM "run_retrospectives"."decisions" d
  JOIN "run_retrospectives"."decision_work_items" l ON l."decision_id" = d."id"
  WHERE d."customer_id" IS NOT DISTINCT FROM s."customer_id"
    AND d."repository_id" IS NOT DISTINCT FROM s."repository_id"
    AND d."fingerprint" = s."fingerprint"
    AND d."decision" = 'accepted'
  ORDER BY d."created_at" ASC, d."id" ASC
  LIMIT 1
) accepted ON TRUE
GROUP BY s."customer_id", s."repository_id", s."fingerprint",
         latest."decision", latest."created_at", accepted."work_item_id", accepted."work_item_ref";

-- A retrospective's findings with this finding's latest decision, its accept's work item, its
-- proposals, and its fingerprint's history in its scope.
CREATE VIEW "run_retrospectives"."v_findings" AS
SELECT f."id" AS "finding_id",
       s."retrospective_id",
       s."customer_id",
       s."repository_id",
       f."fingerprint",
       f."category",
       f."target",
       f."severity",
       f."step",
       f."key",
       f."title",
       f."suggestion",
       f."evidence",
       f."created_at",
       own."decision",
       own."created_at" AS "decided_at",
       own."decided_by",
       own."note" AS "decision_note",
       acc."id" AS "accepted_decision_id",
       link."work_item_id",
       link."work_item_ref",
       link."filed" AS "work_item_filed",
       (SELECT count(*)::int FROM "run_retrospectives"."proposals" p WHERE p."finding_id" = f."id") AS "proposals",
       COALESCE(h."cr_count", 0) AS "seen_in_crs",
       h."latest_decision" AS "scope_decision",
       h."latest_decision_at" AS "scope_decision_at",
       h."accepted_work_item_id" AS "scope_work_item_id",
       h."accepted_work_item_ref" AS "scope_work_item_ref"
FROM "run_retrospectives"."v_finding_scopes" s
JOIN "run_analysis"."findings" f ON f."id" = s."finding_id"
LEFT JOIN LATERAL (
  SELECT d."decision", d."created_at", d."decided_by", d."note"
  FROM "run_retrospectives"."decisions" d
  WHERE d."finding_id" = f."id"
  ORDER BY d."created_at" DESC, d."id" DESC
  LIMIT 1
) own ON TRUE
LEFT JOIN "run_retrospectives"."decisions" acc
  ON acc."finding_id" = f."id" AND acc."decision" = 'accepted'
LEFT JOIN "run_retrospectives"."decision_work_items" link ON link."decision_id" = acc."id"
LEFT JOIN "run_retrospectives"."v_fingerprints" h
  ON h."customer_id" IS NOT DISTINCT FROM s."customer_id"
 AND h."repository_id" IS NOT DISTINCT FROM s."repository_id"
 AND h."fingerprint" = s."fingerprint";
