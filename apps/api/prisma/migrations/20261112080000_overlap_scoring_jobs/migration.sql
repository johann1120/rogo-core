-- Dispatch-owned cross-CR work. Only immutable source identities are copied here;
-- canonical CR facts and selected content remain in their existing owners.
CREATE TABLE dispatch.overlap_scoring_jobs (
  id uuid PRIMARY KEY,
  key varchar(64) NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  pair_key varchar(100) NOT NULL,
  evidence_digest varchar(64) NOT NULL,
  policy_version varchar(100) NOT NULL,
  code_map_version text NOT NULL,
  left_change_request_id uuid NOT NULL,
  right_change_request_id uuid NOT NULL,
  left_snapshot_id varchar(64) NOT NULL,
  right_snapshot_id varchar(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  left_identity jsonb NOT NULL,
  right_identity jsonb NOT NULL,
  state varchar(30) NOT NULL CHECK (state IN ('queued','running','ready','waiting_budget','retryable_failed','unsupported','obsolete')),
  epoch integer NOT NULL DEFAULT 0,
  owner varchar(200),
  attempt_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  retry_at timestamptz,
  ask_id uuid,
  failure_class varchar(100),
  reason varchar(400),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (left_change_request_id <> right_change_request_id),
  CHECK (epoch >= 0 AND attempts >= 0),
  CHECK ((state = 'running') = (owner IS NOT NULL AND attempt_id IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX overlap_scoring_jobs_customer_state_lease_idx ON dispatch.overlap_scoring_jobs(customer_id,state,lease_until);
CREATE INDEX overlap_scoring_jobs_pair_idx ON dispatch.overlap_scoring_jobs(customer_id,repository_id,pair_key);
CREATE INDEX overlap_scoring_jobs_left_cr_idx ON dispatch.overlap_scoring_jobs(left_change_request_id);
CREATE INDEX overlap_scoring_jobs_right_cr_idx ON dispatch.overlap_scoring_jobs(right_change_request_id);
CREATE INDEX overlap_scoring_jobs_due_idx ON dispatch.overlap_scoring_jobs(state,retry_at);

CREATE TABLE dispatch.overlap_scoring_attempts (
  attempt_id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES dispatch.overlap_scoring_jobs(id) ON DELETE CASCADE,
  epoch integer NOT NULL,
  owner varchar(200) NOT NULL,
  budget_day date NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  state varchar(30) NOT NULL,
  ask_id uuid,
  failure_class varchar(100),
  reason varchar(400),
  UNIQUE(job_id,epoch)
);

-- External IDs remain plain IDs as in the paid score store. Explicit cleanup keeps
-- removal atomic even for ancestor cascades or callers outside the application.
CREATE FUNCTION dispatch.remove_overlap_jobs_for_cr() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM dispatch.overlap_scoring_jobs
    WHERE left_change_request_id = OLD.id OR right_change_request_id = OLD.id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER remove_overlap_jobs_after_cr_delete
  AFTER DELETE ON change_requests.change_requests FOR EACH ROW
  EXECUTE FUNCTION dispatch.remove_overlap_jobs_for_cr();

CREATE FUNCTION dispatch.remove_overlap_jobs_for_repository() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM dispatch.overlap_scoring_jobs WHERE repository_id = OLD.id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER remove_overlap_jobs_after_repository_delete
  AFTER DELETE ON organization.repositories FOR EACH ROW
  EXECUTE FUNCTION dispatch.remove_overlap_jobs_for_repository();
