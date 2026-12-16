BEGIN;
-- Expansion A: preserve the old stores until this release has run in production.
CREATE TABLE shared.sweep_leases (key text PRIMARY KEY, holder text NOT NULL, until timestamptz NOT NULL);
CREATE TABLE shared.sweep_cursors (key text PRIMARY KEY, value text NOT NULL);

-- Copy every key, including unknown keys. Legacy lease values here are compatibility
-- projections only; the lease owner is sweep_leases and acquisition also claims the old row.
-- Block old writers before taking snapshots; hold these locks through trigger installation.
LOCK TABLE run_insights.run_record_settings, run_insights.run_audit_settings, run_insights.bot_hook_settings, work_tracking.target_chat_settings, work_tracking.attachment_settings, run_insights.run_retrospective_settings, platform.leases, work_tracking.leases IN SHARE ROW EXCLUSIVE MODE;
-- BEGIN SWEEP BACKFILL
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'run_insights.run_record_settings:' || key, value FROM run_insights.run_record_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'run_insights.run_record_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM run_insights.run_record_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'run_insights.run_audit_settings:' || key, value FROM run_insights.run_audit_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'run_insights.run_audit_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM run_insights.run_audit_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'run_insights.bot_hook_settings:' || key, value FROM run_insights.bot_hook_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'run_insights.bot_hook_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM run_insights.bot_hook_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'work_tracking.target_chat_settings:' || key, value FROM work_tracking.target_chat_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'work_tracking.target_chat_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM work_tracking.target_chat_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'work_tracking.attachment_settings:' || key, value FROM work_tracking.attachment_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'work_tracking.attachment_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM work_tracking.attachment_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_cursors (key, value)
SELECT 'run_insights.run_retrospective_settings:' || key, value FROM run_insights.run_retrospective_settings
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'run_insights.run_retrospective_settings:' || key, split_part(value, '|', 1), split_part(value, '|', 2)::timestamptz
FROM run_insights.run_retrospective_settings WHERE value ~ '^[^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'platform.leases:' || key, holder, until FROM platform.leases
ON CONFLICT (key) DO NOTHING;
INSERT INTO shared.sweep_leases (key, holder, until)
SELECT 'work_tracking.leases:' || key, holder, until FROM work_tracking.leases
ON CONFLICT (key) DO NOTHING;
-- END SWEEP BACKFILL

-- Old code can still advance cursors after the backfill while both versions coexist.
CREATE FUNCTION shared.sync_legacy_sweep_cursor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prefix text := TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME || ':';
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM shared.sweep_cursors WHERE key = prefix || OLD.key;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.key <> NEW.key THEN
    DELETE FROM shared.sweep_cursors WHERE key = prefix || OLD.key;
  END IF;
  INSERT INTO shared.sweep_cursors (key, value) VALUES (prefix || NEW.key, NEW.value)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON run_insights.run_record_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON run_insights.run_audit_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON run_insights.bot_hook_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON work_tracking.target_chat_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON work_tracking.attachment_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();
CREATE TRIGGER sync_shared_sweep_cursor AFTER INSERT OR UPDATE OR DELETE ON run_insights.run_retrospective_settings
FOR EACH ROW EXECUTE FUNCTION shared.sync_legacy_sweep_cursor();

-- The deletion recorder reads the same shared cutoff as the recorder adapters.
CREATE OR REPLACE FUNCTION "run_insights"."note_cr_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  since TIMESTAMPTZ;
BEGIN
  SELECT value::timestamptz INTO since FROM "shared"."sweep_cursors" WHERE key = 'run_insights.run_record_settings:recording_since';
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

COMMIT;
