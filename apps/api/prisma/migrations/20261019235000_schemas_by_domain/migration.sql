-- Database schemas follow the domains (_plans/mvp-rework/13-schemas-by-domain.md, step 3).
--
-- Every table moves to the schema of the functional domain that owns it — level 1 of
-- `_rogo/functional-area-list.yaml`, snake_cased — so the database says who owns a table the way
-- `apps/api/src/<domain>/` does. `public` keeps `_prisma_migrations` and the `vector` extension;
-- the default search_path is unchanged.
--
-- Moved in place (`SET SCHEMA`): metadata only, no row is copied; indexes, constraints,
-- triggers and owned sequences move with their tables, foreign keys and views hold them by OID.
-- Only the names that would collide in their new schema are renamed (D1), to what Prisma derives
-- from the new @@map, as 20260927210000_work_items_schema did. Each run-audit and retrospective
-- view moves to `run_insights` (D2); the two `v_findings` take their feature's name. The three
-- function bodies that name relations by text are recreated, and the three whose messages name
-- the old schema. `grafana_rogo_ro` keeps SELECT on each view (the grant is on the object) and
-- gets USAGE on `run_insights`; it never had any on a table.
--
-- One transaction: `lock_timeout` turns a blocked ALTER into a failure instead of a hung start,
-- and a failure leaves nothing half-moved. Prisma then records the migration as failed and
-- refuses every later `migrate deploy` (P3009) — a restart does not recover it. Recovery
-- (_docs/deploy.md, "A failed migration"): read the failed record and the log, confirm nothing
-- moved, remove the cause, `prisma migrate resolve --rolled-back 20261019235000_schemas_by_domain`,
-- restart.
--
-- The lists below were built from the catalog of a database migrated to the head before this
-- one (111 migrations): 106 tables, 22 views, 7 functions, 24 renames, 14 schemas retired.
-- No compatibility views: a rollback across a migration is refused, the pre-deploy dump is the undo.

BEGIN;

SET LOCAL lock_timeout = '30s';

-- ── 1. The domain schemas ─────────────────────────────────────────────────────

CREATE SCHEMA IF NOT EXISTS "organization";
CREATE SCHEMA IF NOT EXISTS "work_tracking";
CREATE SCHEMA IF NOT EXISTS "change_requests";
CREATE SCHEMA IF NOT EXISTS "agent_execution";
CREATE SCHEMA IF NOT EXISTS "dispatch";
CREATE SCHEMA IF NOT EXISTS "models";
CREATE SCHEMA IF NOT EXISTS "run_insights";
CREATE SCHEMA IF NOT EXISTS "platform";
CREATE SCHEMA IF NOT EXISTS "shared";

-- ── 2. The renames (D1), inside the old schemas ───────────────────────────────

-- To the names Prisma derives from the new @@map: table, primary key, indexes, foreign key and
-- owned sequence. The hand-made CHECKs on work_items' proposals keep their names.

-- work_items.proposals → work_item_proposals
ALTER TABLE "work_items"."proposals" RENAME TO "work_item_proposals";
ALTER TABLE "work_items"."work_item_proposals" RENAME CONSTRAINT "proposals_pkey" TO "work_item_proposals_pkey";
ALTER INDEX "work_items"."proposals_customer_id_status_idx" RENAME TO "work_item_proposals_customer_id_status_idx";
ALTER INDEX "work_items"."proposals_proposed_by_system_id_key_key" RENAME TO "work_item_proposals_proposed_by_system_id_key_key";
ALTER INDEX "work_items"."proposals_work_item_id_idx" RENAME TO "work_item_proposals_work_item_id_idx";

-- target_chat.proposals → target_chat_proposals
ALTER TABLE "target_chat"."proposals" RENAME TO "target_chat_proposals";
ALTER TABLE "target_chat"."target_chat_proposals" RENAME CONSTRAINT "proposals_conversation_id_fkey" TO "target_chat_proposals_conversation_id_fkey";
ALTER TABLE "target_chat"."target_chat_proposals" RENAME CONSTRAINT "proposals_pkey" TO "target_chat_proposals_pkey";
ALTER INDEX "target_chat"."proposals_conversation_id_seq_idx" RENAME TO "target_chat_proposals_conversation_id_seq_idx";
ALTER SEQUENCE "target_chat"."proposals_seq_seq" RENAME TO "target_chat_proposals_seq_seq";

-- target_chat.settings → target_chat_settings
ALTER TABLE "target_chat"."settings" RENAME TO "target_chat_settings";
ALTER TABLE "target_chat"."target_chat_settings" RENAME CONSTRAINT "settings_pkey" TO "target_chat_settings_pkey";

-- attachments.settings → attachment_settings
ALTER TABLE "attachments"."settings" RENAME TO "attachment_settings";
ALTER TABLE "attachments"."attachment_settings" RENAME CONSTRAINT "settings_pkey" TO "attachment_settings_pkey";

-- run_records.settings → run_record_settings
ALTER TABLE "run_records"."settings" RENAME TO "run_record_settings";
ALTER TABLE "run_records"."run_record_settings" RENAME CONSTRAINT "settings_pkey" TO "run_record_settings_pkey";

-- run_audit.settings → run_audit_settings
ALTER TABLE "run_audit"."settings" RENAME TO "run_audit_settings";
ALTER TABLE "run_audit"."run_audit_settings" RENAME CONSTRAINT "settings_pkey" TO "run_audit_settings_pkey";

-- run_retrospectives.settings → run_retrospective_settings
ALTER TABLE "run_retrospectives"."settings" RENAME TO "run_retrospective_settings";
ALTER TABLE "run_retrospectives"."run_retrospective_settings" RENAME CONSTRAINT "settings_pkey" TO "run_retrospective_settings_pkey";

-- bot_hooks.settings → bot_hook_settings
ALTER TABLE "bot_hooks"."settings" RENAME TO "bot_hook_settings";
ALTER TABLE "bot_hooks"."bot_hook_settings" RENAME CONSTRAINT "settings_pkey" TO "bot_hook_settings_pkey";

-- run_audit.v_findings → v_run_audit_findings
ALTER VIEW "run_audit"."v_findings" RENAME TO "v_run_audit_findings";

-- run_retrospectives.v_findings → v_run_retrospective_findings
ALTER VIEW "run_retrospectives"."v_findings" RENAME TO "v_run_retrospective_findings";

-- ── 3. The tables (106) ──────────────────────────────────────────────────────────

-- Metadata only: no row is copied. Indexes, constraints, triggers and owned sequences move with
-- their table; foreign keys, column defaults and views hold them by OID.

-- → agent_execution
ALTER TABLE "public"."activity_agent_panel_members" SET SCHEMA "agent_execution";
ALTER TABLE "public"."activity_agents" SET SCHEMA "agent_execution";
ALTER TABLE "public"."agent_session_events" SET SCHEMA "agent_execution";
ALTER TABLE "public"."agent_sessions" SET SCHEMA "agent_execution";
ALTER TABLE "public"."agent_turns" SET SCHEMA "agent_execution";
ALTER TABLE "public"."agents" SET SCHEMA "agent_execution";
ALTER TABLE "public"."dev_unix_account" SET SCHEMA "agent_execution";
ALTER TABLE "public"."hosted_sessions" SET SCHEMA "agent_execution";
ALTER TABLE "public"."interactive_tickets" SET SCHEMA "agent_execution";
ALTER TABLE "public"."model_requests" SET SCHEMA "agent_execution";

-- → change_requests
ALTER TABLE "cr_intake"."comments" SET SCHEMA "change_requests";
ALTER TABLE "cr_intake"."created_change_requests" SET SCHEMA "change_requests";
ALTER TABLE "cr_intake"."decisions" SET SCHEMA "change_requests";
ALTER TABLE "cr_intake"."intakes" SET SCHEMA "change_requests";
ALTER TABLE "cr_intake"."proposals" SET SCHEMA "change_requests";
ALTER TABLE "cr_intake"."questions" SET SCHEMA "change_requests";
ALTER TABLE "decisions"."decision_labels" SET SCHEMA "change_requests";
ALTER TABLE "decisions"."model_decisions" SET SCHEMA "change_requests";
ALTER TABLE "public"."activities" SET SCHEMA "change_requests";
ALTER TABLE "public"."activity_records" SET SCHEMA "change_requests";
ALTER TABLE "public"."base_conflict_items" SET SCHEMA "change_requests";
ALTER TABLE "public"."base_conflicts" SET SCHEMA "change_requests";
ALTER TABLE "public"."change_requests" SET SCHEMA "change_requests";
ALTER TABLE "public"."implementation_phases" SET SCHEMA "change_requests";
ALTER TABLE "public"."phase_changes" SET SCHEMA "change_requests";
ALTER TABLE "public"."preview_leases" SET SCHEMA "change_requests";
ALTER TABLE "public"."produced_documents" SET SCHEMA "change_requests";
ALTER TABLE "public"."redo_requests" SET SCHEMA "change_requests";
ALTER TABLE "public"."review_threads" SET SCHEMA "change_requests";
ALTER TABLE "public"."step_comments" SET SCHEMA "change_requests";

-- → dispatch
ALTER TABLE "capabilities"."capabilities" SET SCHEMA "dispatch";
ALTER TABLE "capabilities"."members" SET SCHEMA "dispatch";

-- → models
ALTER TABLE "public"."model_asks" SET SCHEMA "models";
ALTER TABLE "public"."model_entries" SET SCHEMA "models";
ALTER TABLE "public"."model_uses" SET SCHEMA "models";
ALTER TABLE "public"."providers" SET SCHEMA "models";
ALTER TABLE "public"."subscription_leases" SET SCHEMA "models";
ALTER TABLE "public"."subscriptions" SET SCHEMA "models";

-- → organization
ALTER TABLE "identity"."systems" SET SCHEMA "organization";
ALTER TABLE "public"."clients" SET SCHEMA "organization";
ALTER TABLE "public"."customers" SET SCHEMA "organization";
ALTER TABLE "public"."products" SET SCHEMA "organization";
ALTER TABLE "public"."projects" SET SCHEMA "organization";
ALTER TABLE "public"."repositories" SET SCHEMA "organization";

-- → platform
ALTER TABLE "agent_approvals"."agent_action_requests" SET SCHEMA "platform";
ALTER TABLE "agent_approvals"."leases" SET SCHEMA "platform";
ALTER TABLE "agent_interface"."agent_signal_outbox" SET SCHEMA "platform";
ALTER TABLE "public"."cr_similarity_index" SET SCHEMA "platform";
ALTER TABLE "public"."notifications" SET SCHEMA "platform";
ALTER TABLE "public"."setting_overrides" SET SCHEMA "platform";

-- → run_insights
ALTER TABLE "bot_hooks"."deliveries" SET SCHEMA "run_insights";
ALTER TABLE "bot_hooks"."bot_hook_settings" SET SCHEMA "run_insights";
ALTER TABLE "bot_hooks"."subscriptions" SET SCHEMA "run_insights";
ALTER TABLE "run_analysis"."analyses" SET SCHEMA "run_insights";
ALTER TABLE "run_analysis"."conversations" SET SCHEMA "run_insights";
ALTER TABLE "run_analysis"."findings" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."attempts" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."attestation_quality" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."audits" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."check_results" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."claims" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."coverage" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."document_ledger" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."doer_claims" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."numbers" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."obligation_ledger" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."ready_check_items" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."review_threads" SET SCHEMA "run_insights";
ALTER TABLE "run_audit"."run_audit_settings" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."attempt_captures" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."cr_identities" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."parts" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."purges" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."record_parts" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."records" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."sealed_outbox" SET SCHEMA "run_insights";
ALTER TABLE "run_records"."run_record_settings" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."changes" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."decision_work_items" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."decisions" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."follow_ups" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."proposals" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."retrospectives" SET SCHEMA "run_insights";
ALTER TABLE "run_retrospectives"."run_retrospective_settings" SET SCHEMA "run_insights";

-- → shared
ALTER TABLE "public"."event_log" SET SCHEMA "shared";

-- → work_tracking
ALTER TABLE "agent_interface"."leases" SET SCHEMA "work_tracking";
ALTER TABLE "attachments"."files" SET SCHEMA "work_tracking";
ALTER TABLE "attachments"."links" SET SCHEMA "work_tracking";
ALTER TABLE "attachments"."attachment_settings" SET SCHEMA "work_tracking";
ALTER TABLE "target_chat"."decisions" SET SCHEMA "work_tracking";
ALTER TABLE "target_chat"."target_chat_proposals" SET SCHEMA "work_tracking";
ALTER TABLE "target_chat"."target_chat_settings" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."bugs" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."change_request_links" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."change_request_order" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."counters" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."epic_plans" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."epics" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."functional_areas" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."initiatives" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."items" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."projects" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."work_item_proposals" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."requests" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."tech_debt" SET SCHEMA "work_tracking";
ALTER TABLE "work_items"."work_item_order" SET SCHEMA "work_tracking";

-- ── 4. The views (22, D2) ─────────────────────────────────────────────────────────

-- Bound by OID, so their definitions follow the tables. 04's v_step_ins and v_step_in_stats are
-- in run_insights already.
ALTER VIEW "run_audit"."v_attempts" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_attestation_quality" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_attestation_reviewer_stats" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_audit_overdue" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_capture_gaps" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_check_results" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_coverage" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_document_ledger" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_doer_claim_stats" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_doer_claims" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_run_audit_findings" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_latest_audits" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_numbers" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_obligation_ledger" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_obligation_stats" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_ready_check_items" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_ready_check_stats" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_review_thread_stats" SET SCHEMA "run_insights";
ALTER VIEW "run_audit"."v_review_threads" SET SCHEMA "run_insights";
ALTER VIEW "run_retrospectives"."v_finding_scopes" SET SCHEMA "run_insights";
ALTER VIEW "run_retrospectives"."v_run_retrospective_findings" SET SCHEMA "run_insights";
ALTER VIEW "run_retrospectives"."v_fingerprints" SET SCHEMA "run_insights";

-- ── 5. The functions ───────────────────────────────────────────────────────────

ALTER FUNCTION "run_analysis"."keep_ended"() SET SCHEMA "run_insights";
ALTER FUNCTION "run_records"."keep_final_capture"() SET SCHEMA "run_insights";
ALTER FUNCTION "run_records"."note_cr_deleted"() SET SCHEMA "run_insights";
ALTER FUNCTION "run_records"."purge"(TEXT, TEXT, TEXT) SET SCHEMA "run_insights";
ALTER FUNCTION "run_records"."refuse_change"() SET SCHEMA "run_insights";
ALTER FUNCTION "run_records"."refuse_truncate"() SET SCHEMA "run_insights";
ALTER FUNCTION "work_items"."items_set_reopened_at"() SET SCHEMA "work_tracking";

-- Recreated: the bodies name relations by text (`refuse_change`, `purge`, `note_cr_deleted`) or
-- their messages name the old schema (`refuse_truncate`, `keep_final_capture`, `keep_ended`).
-- `TG_TABLE_NAME` checks stay true: `parts` and `analyses` keep their names. The specs match
-- "immutable" and "never change", which every message keeps.
CREATE OR REPLACE FUNCTION "run_insights"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'parts'
     AND OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL
     AND NEW.digest = OLD.digest AND NEW.kind = OLD.kind AND NEW.encoding = OLD.encoding
     AND NEW.bytes = OLD.bytes AND NEW.created_at = OLD.created_at
     AND NEW.body_json IS NULL AND NEW.body_blob IS NULL
     AND EXISTS (
       SELECT 1 FROM "run_insights"."purges" p
       WHERE p.digest = NEW.digest AND p.purged_at = NEW.purged_at
     )
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_insights.% is immutable: % refused (only run_insights.purge() removes content)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE FUNCTION "run_insights"."refuse_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'run_insights.% is immutable: TRUNCATE refused', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE FUNCTION "run_insights"."keep_final_capture"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'incomplete'
     AND NEW.activity_record_id = OLD.activity_record_id
     AND NEW.attempt_number = OLD.attempt_number
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_insights.attempt_captures: % refused (a final capture never changes)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE FUNCTION "run_insights"."purge"(p_digest TEXT, p_by TEXT, p_reason TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE
  stamp TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "run_insights"."parts" WHERE digest = p_digest) THEN
    RETURN FALSE;
  END IF;
  INSERT INTO "run_insights"."purges" ("digest", "purged_at", "purged_by", "reason")
  VALUES (p_digest, stamp, p_by, p_reason);
  UPDATE "run_insights"."parts"
  SET body_json = NULL, body_blob = NULL, purged_at = stamp, purge_reason = p_reason
  WHERE digest = p_digest AND purged_at IS NULL;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION "run_insights"."note_cr_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  since TIMESTAMPTZ;
BEGIN
  SELECT value::timestamptz INTO since FROM "run_insights"."run_record_settings" WHERE key = 'recording_since';
  IF OLD.started_at IS NULL OR since IS NULL OR OLD.started_at < since THEN
    RETURN OLD;
  END IF;
  INSERT INTO "run_insights"."cr_identities"
    ("change_request_id", "cr_number", "customer_id", "repository_id", "base_sha", "started_at",
     "deleted_at", "row")
  SELECT OLD.id, OLD.cr_number, pr.customer_id, OLD.repository_id, OLD.base_sha, OLD.started_at,
         CURRENT_TIMESTAMP, to_jsonb(OLD)
  FROM (SELECT 1) one
  LEFT JOIN "organization"."repositories" r ON r.id = OLD.repository_id
  LEFT JOIN "organization"."projects" pj ON pj.id = r.project_id
  LEFT JOIN "organization"."products" pr ON pr.id = pj.product_id
  ON CONFLICT ("change_request_id") DO UPDATE
    SET "deleted_at" = CURRENT_TIMESTAMP, "row" = EXCLUDED."row",
        "base_sha" = COALESCE(EXCLUDED."base_sha", "run_insights"."cr_identities"."base_sha");
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION "run_insights"."keep_ended"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'analyses'
     AND OLD.state IN ('queued', 'running') AND NEW.id = OLD.id
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_insights.%: % refused (an ended analysis and its findings never change)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- ── 6. Grafana's read-only role ───────────────────────────────────────────────

-- Idempotent: the role is cluster-wide, and local's `rogo`, develop's `rogo_develop` and Prisma's
-- shadow database all run this migration on one cluster, perhaps at once.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'grafana_rogo_ro') THEN
    CREATE ROLE "grafana_rogo_ro" NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

-- SELECT is granted on each view and moved with it; the schema the views now live in needs USAGE
-- (04's run-audit migration granted it already; repeated so this file stands on its own). No
-- table grant, no default privileges (rule.grafana-reads-run-audit-only).
GRANT USAGE ON SCHEMA "run_insights" TO "grafana_rogo_ro";

-- ── 7. The retired schemas (14) ───────────────────────────────────────────────

-- Without CASCADE: anything left behind stops the migration instead of being lost.
DROP SCHEMA "work_items";
DROP SCHEMA "cr_intake";
DROP SCHEMA "identity";
DROP SCHEMA "capabilities";
DROP SCHEMA "run_records";
DROP SCHEMA "run_analysis";
DROP SCHEMA "run_retrospectives";
DROP SCHEMA "run_audit";
DROP SCHEMA "bot_hooks";
DROP SCHEMA "attachments";
DROP SCHEMA "target_chat";
DROP SCHEMA "decisions";
DROP SCHEMA "agent_approvals";
DROP SCHEMA "agent_interface";

COMMIT;
