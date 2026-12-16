-- Old API/worker binaries know neither source_version nor source_write_nonce. Their
-- updates must not turn current source-fenced advice into an unfenced old verdict.
ALTER TABLE dispatch.judgements ADD COLUMN source_write_nonce uuid;

CREATE FUNCTION dispatch.fence_legacy_judgement_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.source_version IS NOT NULL
     AND NEW.source_write_nonce IS NOT DISTINCT FROM OLD.source_write_nonce THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fence_legacy_judgement_update
  BEFORE UPDATE ON dispatch.judgements
  FOR EACH ROW EXECUTE FUNCTION dispatch.fence_legacy_judgement_update();
