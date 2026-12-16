CREATE TABLE change_requests.cr_state (
  cr_id uuid PRIMARY KEY REFERENCES change_requests.change_requests(id) ON DELETE CASCADE,
  generation integer NOT NULL CHECK (generation >= 0),
  seq integer NOT NULL CHECK (seq >= 0),
  schema_version integer NOT NULL,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE change_requests.cr_evidence (
  id varchar(64) PRIMARY KEY,
  change_request_id uuid NOT NULL REFERENCES change_requests.change_requests(id) ON DELETE CASCADE,
  generation integer NOT NULL CHECK (generation >= 0),
  key text NOT NULL,
  kind varchar(100) NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (change_request_id, generation, key)
);
ALTER TABLE change_requests.produced_documents ALTER COLUMN activity_record_id DROP NOT NULL;
CREATE TABLE change_requests.cr_control_inputs (
  source_kind varchar(40) NOT NULL,
  source_id text NOT NULL,
  id text PRIMARY KEY,
  change_request_id uuid NOT NULL REFERENCES change_requests.change_requests(id) ON DELETE CASCADE,
  envelope jsonb NOT NULL,
  data jsonb NOT NULL,
  disposition varchar(30) NOT NULL DEFAULT 'pending',
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cr_control_inputs_change_request_id_disposition_idx ON change_requests.cr_control_inputs(change_request_id, disposition);

CREATE UNIQUE INDEX cr_control_inputs_change_request_id_source_kind_source_id_key ON change_requests.cr_control_inputs(change_request_id, source_kind, source_id);

-- One-time archived/draft backfill. Active v8 executions deliberately have no synthesized v9
-- cursor: drain them on their frozen stack before activating v9 readers. Immutable history is
-- retained in owning tables; the compact terminal checkpoint points at its archived evidence.
INSERT INTO change_requests.cr_evidence(id, change_request_id, generation, key, kind, payload)
SELECT 'legacy-' || md5(cr.id::text), cr.id, 0, 'legacy-terminal', 'event',
  jsonb_build_object('legacy', true, 'status', cr.status, 'prUrl', cr.pr_url,
    'recordIds', COALESCE((SELECT jsonb_agg(ar.id ORDER BY ar.created_at, ar.id)
      FROM change_requests.activity_records ar WHERE ar.change_request_id = cr.id), '[]'::jsonb),
    'eventIds', COALESCE((SELECT jsonb_agg(el.id ORDER BY el.created_at, el.id)
      FROM shared.event_log el WHERE el.change_request_id = cr.id), '[]'::jsonb))
FROM change_requests.change_requests cr
WHERE cr.status IN ('completed', 'failed', 'cancelled');

INSERT INTO change_requests.cr_state(cr_id, generation, seq, schema_version, state)
SELECT cr.id, 0, 0, 1, jsonb_build_object(
  'crId', cr.id::text, 'schemaVersion', 1, 'generation', 0, 'executionEpoch', 0, 'seq', 0,
  'correlationId', cr.id::text, 'definitionHash', cr.definition_hash,
  'lifecycle', CASE WHEN cr.status = 'draft' THEN jsonb_build_object('kind', 'draft')
    ELSE jsonb_build_object('kind', 'terminal', 'outcome', cr.status,
      'at', to_char(COALESCE(cr.completed_at, cr.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'evidenceRefs', jsonb_build_array(jsonb_build_object('kind', 'event', 'id', 'legacy-' || md5(cr.id::text))),
      'retiredParkRef', NULL) END,
  'position', jsonb_build_object('crStepKey', NULL, 'crStepIndex', -1, 'phaseId', NULL,
    'phaseIndex', -1, 'phaseStepKey', NULL, 'phaseStepIndex', -1,
    'activityType', NULL, 'cycle', 0, 'gateAt', NULL),
  'steps', '{}'::jsonb, 'gates', '{}'::jsonb, 'phases', '[]'::jsonb,
  'panels', '{}'::jsonb, 'counters', '{}'::jsonb, 'park', NULL,
  'inputs', '[]'::jsonb, 'rejected', '[]'::jsonb,
  'control', jsonb_build_object('paused', false, 'pausedSince', NULL, 'stop', jsonb_build_object('at', NULL, 'passed', false, 'epoch', 0, 'releaseRef', NULL)),
  'delivery', jsonb_build_object('pr', CASE WHEN cr.pr_url IS NULL THEN NULL
    ELSE jsonb_build_object('url', cr.pr_url, 'number', NULL) END, 'closeRecordRef', NULL, 'mergeRecordRef', NULL)
)
FROM change_requests.change_requests cr
WHERE cr.status IN ('draft', 'completed', 'failed', 'cancelled');
