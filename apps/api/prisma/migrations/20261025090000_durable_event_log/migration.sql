BEGIN;
-- Keep the historical event IDs/envelopes. Sequence reflects stable historical chronology;
-- future appends allocate under the stream counter lock, independently of CrState.seq.
ALTER TABLE shared.event_log ADD COLUMN stream text, ADD COLUMN seq integer;
UPDATE shared.event_log SET stream = CASE
  WHEN change_request_id IS NOT NULL THEN 'cr/' || change_request_id::text
  ELSE 'platform/' || COALESCE(entity_type, 'workflow') || '/' || COALESCE(entity_id::text, 'global')
END;
WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY stream ORDER BY created_at, id)::integer AS seq
  FROM shared.event_log
)
UPDATE shared.event_log e SET seq = numbered.seq FROM numbered WHERE numbered.id = e.id;
ALTER TABLE shared.event_log ALTER COLUMN stream SET NOT NULL, ALTER COLUMN seq SET NOT NULL;
CREATE UNIQUE INDEX event_log_stream_seq_key ON shared.event_log(stream, seq);
CREATE TABLE shared.event_log_streams (stream text PRIMARY KEY, seq integer NOT NULL DEFAULT 0);
INSERT INTO shared.event_log_streams (stream, seq)
SELECT stream, max(seq) FROM shared.event_log GROUP BY stream;

-- One existing outbox, discriminated between scoped signals and complete event deliveries.
ALTER TABLE platform.agent_signal_outbox
  ADD COLUMN delivery_kind varchar(10) NOT NULL DEFAULT 'signal',
  ADD COLUMN envelope text,
  ALTER COLUMN type TYPE varchar(100),
  ALTER COLUMN subject_kind DROP NOT NULL,
  ALTER COLUMN subject_id DROP NOT NULL,
  ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE platform.agent_signal_outbox
  DROP CONSTRAINT agent_signal_outbox_type_check,
  DROP CONSTRAINT agent_signal_outbox_subject_kind_check,
  DROP CONSTRAINT agent_signal_outbox_change_request_subject_check;
ALTER TABLE platform.agent_signal_outbox ADD CONSTRAINT agent_signal_outbox_delivery_check CHECK (
  (delivery_kind = 'signal' AND envelope IS NULL AND customer_id IS NOT NULL
    AND subject_kind IS NOT NULL AND subject_id IS NOT NULL
    AND type ~ '^(cr|work)[.]signal[.][a-z_]+$'
    AND subject_kind IN ('change_request', 'work_item', 'work_item_proposal')
    AND (subject_kind <> 'change_request' OR (change_request_id IS NOT NULL AND change_request_id = subject_id)))
  OR
  (delivery_kind = 'event' AND envelope IS NOT NULL
    AND subject_kind IS NULL AND subject_id IS NULL AND customer_id IS NULL)
);
COMMIT;
