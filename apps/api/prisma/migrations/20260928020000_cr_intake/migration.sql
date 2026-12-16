-- Change request intake's records, in their own Postgres schema `cr_intake`
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e).
--
-- A new schema and six tables; nothing existing changes. An intake is a
-- record (decision 10): its proposal versions, questions with every answer
-- given, decisions, comments and the change requests approving created. Every
-- id that points outside `cr_intake` (customer, work item, repository, change
-- request) is a plain id with no foreign key: the feature reaches the others
-- only through their published ports (decision 2).
--
-- Generated with `prisma migrate diff --from-config-datasource --to-schema
-- prisma/schema.prisma --script`. The partial unique index and the CHECKs at
-- the end are written by hand: Prisma does not model them and ignores them
-- when it diffs.
--
-- Prisma creates every schema the datasource lists before it applies
-- migrations (a `migrate reset` always does), so `cr_intake` can already be
-- there, empty: IF NOT EXISTS.
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "cr_intake";

-- CreateTable
CREATE TABLE "cr_intake"."intakes" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "work_item_ref" VARCHAR(20) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "number" INTEGER NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'reading',
    "mode" VARCHAR(20) NOT NULL,
    "session_key" VARCHAR(100),
    "pinned" JSONB NOT NULL,
    "done_when" JSONB NOT NULL,
    "work_item_version" TIMESTAMPTZ NOT NULL,
    "work_item_digest" VARCHAR(64) NOT NULL,
    "assignments" JSONB,
    "engine_draft" JSONB,
    "verdict" VARCHAR(20),
    "submitted_version" INTEGER,
    "created_by" VARCHAR(255),
    "approved_by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "approved_at" TIMESTAMPTZ,

    CONSTRAINT "intakes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cr_intake"."proposals" (
    "intake_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "proposal" JSONB NOT NULL,
    "changed" JSONB NOT NULL DEFAULT '[]',
    "submitted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("intake_id","version")
);

-- CreateTable
CREATE TABLE "cr_intake"."questions" (
    "intake_id" UUID NOT NULL,
    "id" VARCHAR(10) NOT NULL,
    "batch" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "affects" JSONB NOT NULL,
    "location" VARCHAR(500),
    "options" JSONB NOT NULL,
    "answer" JSONB,
    "answered_by" VARCHAR(255),
    "answered_at" TIMESTAMPTZ,
    "history" JSONB NOT NULL DEFAULT '[]',
    "call_id" VARCHAR(100),
    "asked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "questions_pkey" PRIMARY KEY ("intake_id","id")
);

-- CreateTable
CREATE TABLE "cr_intake"."decisions" (
    "intake_id" UUID NOT NULL,
    "id" VARCHAR(10) NOT NULL,
    "decision" TEXT NOT NULL,
    "chosen" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "question_id" VARCHAR(10),
    "location" VARCHAR(500),

    CONSTRAINT "decisions_pkey" PRIMARY KEY ("intake_id","id")
);

-- CreateTable
CREATE TABLE "cr_intake"."comments" (
    "id" UUID NOT NULL,
    "intake_id" UUID NOT NULL,
    "anchor" VARCHAR(60) NOT NULL,
    "text" TEXT NOT NULL,
    "by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cr_intake"."created_change_requests" (
    "intake_id" UUID NOT NULL,
    "key" VARCHAR(10) NOT NULL,
    "position" INTEGER NOT NULL,
    "repository_id" UUID NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "change_request_id" UUID,
    "linked" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ,

    CONSTRAINT "created_change_requests_pkey" PRIMARY KEY ("intake_id","key")
);

-- CreateIndex
CREATE INDEX "intakes_customer_id_status_idx" ON "cr_intake"."intakes"("customer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "intakes_work_item_id_number_key" ON "cr_intake"."intakes"("work_item_id", "number");

-- CreateIndex
CREATE INDEX "comments_intake_id_created_at_idx" ON "cr_intake"."comments"("intake_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "created_change_requests_change_request_id_key" ON "cr_intake"."created_change_requests"("change_request_id");

-- AddForeignKey
ALTER TABLE "cr_intake"."proposals" ADD CONSTRAINT "proposals_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "cr_intake"."intakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cr_intake"."questions" ADD CONSTRAINT "questions_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "cr_intake"."intakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cr_intake"."decisions" ADD CONSTRAINT "decisions_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "cr_intake"."intakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cr_intake"."comments" ADD CONSTRAINT "comments_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "cr_intake"."intakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cr_intake"."created_change_requests" ADD CONSTRAINT "created_change_requests_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "cr_intake"."intakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── By hand: what Prisma does not model ────────────────────────────────────

-- One open intake per work item. The service checks first and answers 409
-- INTAKE_OPEN; this backs it when two starts race. The statuses it leaves out
-- are the closed ones — keep the list in step with `intakes_status` below and
-- with CLOSED_INTAKE_STATUSES (core/cr-intake/types.ts).
CREATE UNIQUE INDEX "intakes_one_open_per_work_item"
  ON "cr_intake"."intakes" ("work_item_id")
  WHERE status NOT IN ('approved', 'closed', 'cancelled', 'failed');

-- The VarChar enums, as the store's types name them.
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_status"
  CHECK (status IN ('reading', 'drafting', 'asking', 'submitted', 'approving', 'approved', 'closed', 'cancelled', 'failed'));
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_mode"
  CHECK (mode IN ('auto_session', 'headless'));
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_kind"
  CHECK (kind IN ('request', 'bug', 'tech_debt', 'epic'));
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_verdict"
  CHECK (verdict IS NULL OR verdict IN ('proceed', 'needs_epic', 'duplicate_of', 'reject', 'defer'));
ALTER TABLE "cr_intake"."decisions" ADD CONSTRAINT "decisions_source"
  CHECK (source IN ('owner', 'code', 'default', 'carried'));

-- A verdict exactly when a version was submitted: both are written by the
-- submit that sets them.
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_verdict_with_submitted_version"
  CHECK ((verdict IS NULL) = (submitted_version IS NULL));

-- Numbers, versions, batches and positions count from 1.
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_number_positive"
  CHECK (number > 0);
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_submitted_version_positive"
  CHECK (submitted_version IS NULL OR submitted_version > 0);
ALTER TABLE "cr_intake"."proposals" ADD CONSTRAINT "proposals_version_positive"
  CHECK (version > 0);
ALTER TABLE "cr_intake"."questions" ADD CONSTRAINT "questions_batch_positive"
  CHECK (batch > 0);
ALTER TABLE "cr_intake"."created_change_requests" ADD CONSTRAINT "created_change_requests_position_positive"
  CHECK (position > 0);

-- The pins and a proposal are objects; the lines, what changed and an
-- answer's history are lists.
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_pinned_object"
  CHECK (jsonb_typeof(pinned) = 'object');
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_done_when_array"
  CHECK (jsonb_typeof(done_when) = 'array');
ALTER TABLE "cr_intake"."proposals" ADD CONSTRAINT "proposals_proposal_object"
  CHECK (jsonb_typeof(proposal) = 'object');
ALTER TABLE "cr_intake"."proposals" ADD CONSTRAINT "proposals_changed_array"
  CHECK (jsonb_typeof(changed) = 'array');
ALTER TABLE "cr_intake"."questions" ADD CONSTRAINT "questions_history_array"
  CHECK (jsonb_typeof(history) = 'array');

-- An answer carries when it was given (and who gave it, when known); an
-- unanswered question has neither.
ALTER TABLE "cr_intake"."questions" ADD CONSTRAINT "questions_answered_whole"
  CHECK ((answer IS NULL) = (answered_at IS NULL) AND (answer IS NOT NULL OR answered_by IS NULL));
