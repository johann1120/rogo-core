-- The Run Record Store (_plans/cr-retro/run-analysis-service.md, phase 3).
--
-- Schema `run_records`: every change request run leaves one immutable run record, a manifest
-- naming parts stored once by digest. Plain ids, no foreign keys into `public`: a record
-- outlives its change request. A trigger refuses every UPDATE, DELETE and TRUNCATE on parts,
-- records, record_parts and purges; `run_records.purge()` alone removes a part's body, logged
-- (rule.run-record-immutable). `recording_since` is set to the time this migration ran: only
-- change requests started after it get records (operator decision, 2026-10-04).

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "run_records";

-- CreateTable
CREATE TABLE "run_records"."parts" (
    "digest" CHAR(64) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "encoding" VARCHAR(10) NOT NULL,
    "body_json" JSONB,
    "body_blob" BYTEA,
    "bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purged_at" TIMESTAMPTZ,
    "purge_reason" TEXT,

    CONSTRAINT "parts_pkey" PRIMARY KEY ("digest")
);

-- CreateTable
CREATE TABLE "run_records"."attempt_captures" (
    "activity_record_id" UUID NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "change_request_id" UUID NOT NULL,
    "state" VARCHAR(12) NOT NULL,
    "tries" INTEGER NOT NULL DEFAULT 1,
    "captured_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "parts" JSONB NOT NULL,
    "gaps" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "attempt_captures_pkey" PRIMARY KEY ("activity_record_id","attempt_number")
);

-- CreateTable
CREATE TABLE "run_records"."records" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "cr_number" INTEGER NOT NULL,
    "customer_id" UUID,
    "repository_id" UUID,
    "kind" VARCHAR(10) NOT NULL,
    "as_of" TIMESTAMPTZ NOT NULL,
    "cr_status" VARCHAR(100),
    "schema_version" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "manifest_digest" CHAR(64) NOT NULL,
    "gaps" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_records"."record_parts" (
    "record_id" UUID NOT NULL,
    "role" VARCHAR(300) NOT NULL,
    "digest" CHAR(64) NOT NULL,

    CONSTRAINT "record_parts_pkey" PRIMARY KEY ("record_id","role")
);

-- CreateTable
CREATE TABLE "run_records"."purges" (
    "id" BIGSERIAL NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "purged_at" TIMESTAMPTZ NOT NULL,
    "purged_by" VARCHAR(255) NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "purges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_records"."sealed_outbox" (
    "record_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ,

    CONSTRAINT "sealed_outbox_pkey" PRIMARY KEY ("record_id")
);

-- CreateTable
CREATE TABLE "run_records"."cr_identities" (
    "change_request_id" UUID NOT NULL,
    "cr_number" INTEGER NOT NULL,
    "customer_id" UUID,
    "repository_id" UUID NOT NULL,
    "base_sha" VARCHAR(64),
    "started_at" TIMESTAMPTZ,
    "captured_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ,
    "row" JSONB,

    CONSTRAINT "cr_identities_pkey" PRIMARY KEY ("change_request_id")
);

-- CreateTable
CREATE TABLE "run_records"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "parts_kind_idx" ON "run_records"."parts"("kind");

-- CreateIndex
CREATE INDEX "attempt_captures_change_request_id_idx" ON "run_records"."attempt_captures"("change_request_id");

-- CreateIndex
CREATE INDEX "records_change_request_id_kind_as_of_idx" ON "run_records"."records"("change_request_id", "kind", "as_of" DESC);

-- CreateIndex
CREATE INDEX "records_customer_id_created_at_idx" ON "run_records"."records"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "records_repository_id_idx" ON "run_records"."records"("repository_id");

-- CreateIndex
CREATE INDEX "record_parts_digest_idx" ON "run_records"."record_parts"("digest");

-- CreateIndex
CREATE INDEX "purges_digest_idx" ON "run_records"."purges"("digest");

-- CreateIndex
CREATE INDEX "sealed_outbox_delivered_at_idx" ON "run_records"."sealed_outbox"("delivered_at");

-- CreateIndex
CREATE INDEX "cr_identities_deleted_at_idx" ON "run_records"."cr_identities"("deleted_at");

-- AddForeignKey
ALTER TABLE "run_records"."record_parts" ADD CONSTRAINT "record_parts_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "run_records"."records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_records"."record_parts" ADD CONSTRAINT "record_parts_digest_fkey" FOREIGN KEY ("digest") REFERENCES "run_records"."parts"("digest") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written below: Prisma does not model these, so they are no drift. ────────────────

-- One final record per change request.
CREATE UNIQUE INDEX "records_one_final_per_cr" ON "run_records"."records"("change_request_id") WHERE "kind" = 'final';

ALTER TABLE "run_records"."records" ADD CONSTRAINT "records_kind_check" CHECK ("kind" IN ('final', 'snapshot'));
ALTER TABLE "run_records"."parts" ADD CONSTRAINT "parts_encoding_check" CHECK ("encoding" IN ('json', 'gzip'));
ALTER TABLE "run_records"."attempt_captures" ADD CONSTRAINT "attempt_captures_state_check" CHECK ("state" IN ('final', 'incomplete'));

-- The cutoff: only change requests started after this migration ran get records.
INSERT INTO "run_records"."settings" ("key", "value")
VALUES ('recording_since', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
ON CONFLICT ("key") DO NOTHING;

-- Immutability. Every UPDATE, DELETE or TRUNCATE is refused, with one shape let through: a
-- purge — a part's body nulled and stamped, its kind, encoding, size and digest untouched, with
-- a `purges` row for that digest at that moment already written. Content can only ever be
-- removed, never changed, and every removal is logged, whoever runs the statement.
CREATE FUNCTION "run_records"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'parts'
     AND OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL
     AND NEW.digest = OLD.digest AND NEW.kind = OLD.kind AND NEW.encoding = OLD.encoding
     AND NEW.bytes = OLD.bytes AND NEW.created_at = OLD.created_at
     AND NEW.body_json IS NULL AND NEW.body_blob IS NULL
     AND EXISTS (
       SELECT 1 FROM "run_records"."purges" p
       WHERE p.digest = NEW.digest AND p.purged_at = NEW.purged_at
     )
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_records.% is immutable: % refused (only run_records.purge() removes content)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "parts_immutable" BEFORE UPDATE OR DELETE ON "run_records"."parts"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."refuse_change"();
CREATE TRIGGER "records_immutable" BEFORE UPDATE OR DELETE ON "run_records"."records"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."refuse_change"();
CREATE TRIGGER "record_parts_immutable" BEFORE UPDATE OR DELETE ON "run_records"."record_parts"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."refuse_change"();
CREATE TRIGGER "purges_immutable" BEFORE UPDATE OR DELETE ON "run_records"."purges"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."refuse_change"();

CREATE FUNCTION "run_records"."refuse_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'run_records.% is immutable: TRUNCATE refused', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "parts_no_truncate" BEFORE TRUNCATE ON "run_records"."parts"
  FOR EACH STATEMENT EXECUTE FUNCTION "run_records"."refuse_truncate"();
CREATE TRIGGER "records_no_truncate" BEFORE TRUNCATE ON "run_records"."records"
  FOR EACH STATEMENT EXECUTE FUNCTION "run_records"."refuse_truncate"();
CREATE TRIGGER "record_parts_no_truncate" BEFORE TRUNCATE ON "run_records"."record_parts"
  FOR EACH STATEMENT EXECUTE FUNCTION "run_records"."refuse_truncate"();
CREATE TRIGGER "purges_no_truncate" BEFORE TRUNCATE ON "run_records"."purges"
  FOR EACH STATEMENT EXECUTE FUNCTION "run_records"."refuse_truncate"();

-- A final capture never changes and no capture is deleted; an incomplete one is replaced by a
-- later try.
CREATE FUNCTION "run_records"."keep_final_capture"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'incomplete'
     AND NEW.activity_record_id = OLD.activity_record_id
     AND NEW.attempt_number = OLD.attempt_number
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_records.attempt_captures: % refused (a final capture never changes)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "attempt_captures_final" BEFORE UPDATE OR DELETE ON "run_records"."attempt_captures"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."keep_final_capture"();

-- The one way content leaves: the log row first, then the body nulled in the same transaction.
-- A part already purged is logged again and otherwise left as it is. False for an unknown digest.
CREATE FUNCTION "run_records"."purge"(p_digest TEXT, p_by TEXT, p_reason TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE
  stamp TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "run_records"."parts" WHERE digest = p_digest) THEN
    RETURN FALSE;
  END IF;
  INSERT INTO "run_records"."purges" ("digest", "purged_at", "purged_by", "reason")
  VALUES (p_digest, stamp, p_by, p_reason);
  UPDATE "run_records"."parts"
  SET body_json = NULL, body_blob = NULL, purged_at = stamp, purge_reason = p_reason
  WHERE digest = p_digest AND purged_at IS NULL;
  RETURN TRUE;
END;
$$;

-- The deletion trail: a change request deleted after the cutoff leaves its identity and its last
-- row, so its record can still be sealed from what was captured.
CREATE FUNCTION "run_records"."note_cr_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  since TIMESTAMPTZ;
BEGIN
  SELECT value::timestamptz INTO since FROM "run_records"."settings" WHERE key = 'recording_since';
  IF OLD.started_at IS NULL OR since IS NULL OR OLD.started_at < since THEN
    RETURN OLD;
  END IF;
  INSERT INTO "run_records"."cr_identities"
    ("change_request_id", "cr_number", "customer_id", "repository_id", "base_sha", "started_at",
     "deleted_at", "row")
  SELECT OLD.id, OLD.cr_number, pr.customer_id, OLD.repository_id, OLD.base_sha, OLD.started_at,
         CURRENT_TIMESTAMP, to_jsonb(OLD)
  FROM (SELECT 1) one
  LEFT JOIN "public"."repositories" r ON r.id = OLD.repository_id
  LEFT JOIN "public"."projects" pj ON pj.id = r.project_id
  LEFT JOIN "public"."products" pr ON pr.id = pj.product_id
  ON CONFLICT ("change_request_id") DO UPDATE
    SET "deleted_at" = CURRENT_TIMESTAMP, "row" = EXCLUDED."row",
        "base_sha" = COALESCE(EXCLUDED."base_sha", "run_records"."cr_identities"."base_sha");
  RETURN OLD;
END;
$$;

CREATE TRIGGER "change_requests_run_record_trail" BEFORE DELETE ON "public"."change_requests"
  FOR EACH ROW EXECUTE FUNCTION "run_records"."note_cr_deleted"();
