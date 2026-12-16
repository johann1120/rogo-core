-- Failures always visible (_plans/failures-always-visible.md, Phase 1): each failure is kept on
-- the row the page that owns it reads, not only in an event or one API response.
--
-- `activity_records.delivery_error`: the step's delivery (artifacts, step commit, push) failed after
-- the record was closed with the agent's result — the record keeps that status, this says why the
-- step parked. `intakes.failure_reason`: why a headless intake failed (not the rework `reason`).
-- `filing_error` on a finding's decision and on a bot's proposal: the accept was kept but filing the
-- work item failed; cleared when File it lands.

-- AlterTable
ALTER TABLE "public"."activity_records" ADD COLUMN "delivery_error" TEXT;

-- AlterTable
ALTER TABLE "cr_intake"."intakes" ADD COLUMN "failure_reason" TEXT;

-- AlterTable
ALTER TABLE "run_retrospectives"."decisions" ADD COLUMN "filing_error" TEXT;

-- AlterTable
ALTER TABLE "work_items"."proposals" ADD COLUMN "filing_error" TEXT;

-- The finding view carries its accept's filing error, as its last column (a view can only gain
-- columns at its end).
CREATE OR REPLACE VIEW "run_retrospectives"."v_findings" AS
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
       h."accepted_work_item_ref" AS "scope_work_item_ref",
       acc."filing_error"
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
