-- Expand: old judgements remain readable; only new, source-fenced records are current.
ALTER TABLE dispatch.judgements ADD COLUMN source_version varchar(64);
CREATE TABLE dispatch.change_impact_jobs (
  id uuid PRIMARY KEY,
  key varchar(64) NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  change_request_id uuid NOT NULL,
  since_key text NOT NULL,
  head_sha text NOT NULL,
  source_version varchar(64) NOT NULL,
  code_map_version text NOT NULL,
  source_identity jsonb NOT NULL,
  state varchar(30) NOT NULL CHECK (state IN ('queued','running','ready','waiting_budget','waiting_model','retryable_failed','unsupported','obsolete')),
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
  CHECK (epoch>=0 AND attempts>=0),
  CHECK ((state='running')=(owner IS NOT NULL AND attempt_id IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE UNIQUE INDEX change_impact_jobs_current_cr_idx ON dispatch.change_impact_jobs(customer_id,change_request_id) WHERE state<>'obsolete';
CREATE INDEX change_impact_jobs_customer_lease_idx ON dispatch.change_impact_jobs(customer_id,state,lease_until);
CREATE INDEX change_impact_jobs_cr_idx ON dispatch.change_impact_jobs(change_request_id);
CREATE INDEX change_impact_jobs_repo_idx ON dispatch.change_impact_jobs(repository_id);
CREATE INDEX change_impact_jobs_due_idx ON dispatch.change_impact_jobs(state,retry_at);
CREATE TABLE dispatch.change_impact_attempts (
  attempt_id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES dispatch.change_impact_jobs(id) ON DELETE CASCADE,
  epoch integer NOT NULL,
  owner varchar(200) NOT NULL,
  budget_day date NOT NULL,
  paid boolean NOT NULL,
  state varchar(30) NOT NULL,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  ask_id uuid,
  failure_class varchar(100),
  reason varchar(400),
  UNIQUE(job_id,epoch)
);
CREATE TABLE dispatch.change_impact_budget (
  customer_id uuid NOT NULL,
  day date NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  PRIMARY KEY(customer_id,day)
);
CREATE FUNCTION dispatch.remove_impact_jobs_for_cr() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM dispatch.change_impact_jobs WHERE change_request_id=OLD.id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER remove_impact_jobs_after_cr_delete AFTER DELETE ON change_requests.change_requests FOR EACH ROW EXECUTE FUNCTION dispatch.remove_impact_jobs_for_cr();
CREATE FUNCTION dispatch.remove_impact_jobs_for_repository() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM dispatch.change_impact_jobs WHERE repository_id=OLD.id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER remove_impact_jobs_after_repository_delete AFTER DELETE ON organization.repositories FOR EACH ROW EXECUTE FUNCTION dispatch.remove_impact_jobs_for_repository();
