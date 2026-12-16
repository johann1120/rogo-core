-- The baseline schema, squashed (2026-09-04).
--
-- Replaces the 24 incremental migrations that grew the schema between
-- 2026-05-26 and 2026-09-02. Squashing is safe and correct HERE and would not
-- be later: this project has no release, no deployed environment and no
-- database anyone must preserve, so there is no history for a migration to
-- carry a database THROUGH. Every environment is created from empty.
--
-- The old files are not lost — they are in git history, with the reasoning
-- each one carried in its comments. What is gone is the obligation to replay
-- twenty-four steps to reach a schema this file states once.
--
-- Once a database exists that cannot be recreated, this stops being allowed:
-- from that point migrations are append-only and a squash would strand it.
--
-- Everything below is generated from `prisma/schema.prisma` by
-- `prisma migrate diff --from-empty --to-schema`, EXCEPT the pgvector block at
-- the end, which Prisma cannot express: it has no vector type (the column is
-- `Unsupported("vector(1024)")`) and no way to declare an hnsw index.

-- pgvector must exist before the table that uses the type.
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "clients" (
    "id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repositories" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "repo_url" TEXT NOT NULL,
    "default_branch" VARCHAR(255) NOT NULL DEFAULT 'develop',
    "clone_path" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "assurance_level_pin" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "type" VARCHAR(100) NOT NULL,
    "family" VARCHAR(64),
    "configuration" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activities" (
    "activity_type" VARCHAR(100) NOT NULL,
    "display_name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "mode" VARCHAR(20) NOT NULL,
    "role" VARCHAR(100) NOT NULL,
    "output_shape" VARCHAR(50) NOT NULL,
    "context_requirements" JSONB NOT NULL DEFAULT '{}',
    "structured_contract" VARCHAR(100),
    "prompt_template_path" VARCHAR(500),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activities_pkey" PRIMARY KEY ("activity_type")
);

-- CreateTable
CREATE TABLE "activity_agents" (
    "id" UUID NOT NULL,
    "activity_type" VARCHAR(100) NOT NULL,
    "agent_id" UUID,
    "scope_level" VARCHAR(50) NOT NULL,
    "scope_id" UUID,
    "scoped_client_id" UUID,
    "scoped_customer_id" UUID,
    "scoped_repository_id" UUID,
    "scoped_change_request_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "activity_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_requests" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "description" TEXT,
    "status" VARCHAR(100) NOT NULL DEFAULT 'draft',
    "feature_branch_name" VARCHAR(255),
    "target_branch" VARCHAR(255) NOT NULL DEFAULT 'develop',
    "pr_url" TEXT,
    "worktree_path" TEXT,
    "definition_snapshot" JSONB,
    "definition_hash" VARCHAR(64),
    "cr_number" INTEGER NOT NULL,
    "slug" VARCHAR(255) NOT NULL,
    "kind" VARCHAR(20),
    "assurance_level_pin" INTEGER,
    "created_by" VARCHAR(255),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "paused_at" TIMESTAMPTZ,

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fleet_state" (
    "change_request_id" UUID NOT NULL,
    "deploy_sha" VARCHAR(100) NOT NULL DEFAULT 'unknown',
    "repository_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "cr_number" INTEGER NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "current_phase_id" UUID,
    "workflow_id" VARCHAR(255),
    "last_event_type" VARCHAR(100),
    "last_activity_type" VARCHAR(100),
    "last_correlation_id" VARCHAR(255),
    "open_session_ids" JSONB NOT NULL DEFAULT '[]',
    "last_event_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "fleet_state_pkey" PRIMARY KEY ("change_request_id")
);

-- CreateTable
CREATE TABLE "implementation_phases" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "phase_number" INTEGER NOT NULL,
    "phase_name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "status" VARCHAR(100) NOT NULL DEFAULT 'pending',
    "commit_sha" VARCHAR(40),
    "commit_message" TEXT,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "superseded_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "implementation_phases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_records" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "phase_id" UUID,
    "activity_type" VARCHAR(100) NOT NULL,
    "agent_id" UUID,
    "status" VARCHAR(100) NOT NULL DEFAULT 'pending',
    "attempt_number" INTEGER NOT NULL DEFAULT 1,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "input_data" JSONB,
    "output_data" JSONB,
    "error_message" TEXT,
    "correlation_id" VARCHAR(255),
    "delivered_sha" VARCHAR(64),
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "activity_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_comments" (
    "id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "author_type" VARCHAR(50) NOT NULL,
    "author_id" VARCHAR(255),
    "comment_text" TEXT NOT NULL,
    "is_resolved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "step_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_sessions" (
    "id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "status" VARCHAR(50) NOT NULL DEFAULT 'active',
    "tokens_input" INTEGER NOT NULL DEFAULT 0,
    "tokens_output" INTEGER NOT NULL DEFAULT 0,
    "api_cost_usd" DECIMAL(10,6) NOT NULL DEFAULT 0,
    "model" VARCHAR(100),
    "prompt_hash" VARCHAR(64),
    "config_hash" VARCHAR(64),
    "template_sha" VARCHAR(64),
    "error_message" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ,

    CONSTRAINT "agent_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_turns" (
    "id" UUID NOT NULL,
    "agent_session_id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "correlation_id" VARCHAR(255),
    "turn_index" INTEGER NOT NULL,
    "role" VARCHAR(50) NOT NULL DEFAULT 'assistant',
    "text" TEXT,
    "text_bytes" INTEGER NOT NULL DEFAULT 0,
    "tool_calls" JSONB NOT NULL DEFAULT '[]',
    "tokens_input" INTEGER NOT NULL DEFAULT 0,
    "tokens_output" INTEGER NOT NULL DEFAULT 0,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "started_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_turns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "change_request_id" UUID,
    "recipient_user_id" VARCHAR(255) NOT NULL,
    "type" VARCHAR(100) NOT NULL,
    "severity" VARCHAR(50) NOT NULL DEFAULT 'info',
    "title" VARCHAR(500) NOT NULL,
    "message" TEXT,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interactive_tickets" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "phase_id" UUID,
    "activity_type" VARCHAR(100) NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "outcome" VARCHAR(20),
    "comments" TEXT,
    "cr_number" INTEGER NOT NULL,
    "cr_slug" VARCHAR(255) NOT NULL,
    "repository_id" UUID NOT NULL,
    "worktree_path" VARCHAR(1000) NOT NULL,
    "branch" VARCHAR(255) NOT NULL,
    "step_key" VARCHAR(255),
    "prompt_seed" TEXT,
    "prior_comments" JSONB NOT NULL DEFAULT '[]',
    "provider_session_id" VARCHAR(255),
    "assignee_user_id" VARCHAR(255),
    "correlation_id" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,
    "resolved_by_user_id" VARCHAR(255),

    CONSTRAINT "interactive_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_session_events" (
    "ticket_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "event" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_session_events_pkey" PRIMARY KEY ("ticket_id","seq")
);

-- CreateTable
CREATE TABLE "event_log" (
    "id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "entity_type" VARCHAR(100),
    "entity_id" UUID,
    "change_request_id" UUID,
    "user_id" VARCHAR(255),
    "correlation_id" VARCHAR(255),
    "event_data" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event_id" VARCHAR(255),

    CONSTRAINT "event_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cr_similarity_index" (
    "change_request_id" UUID NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "indexed_text" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cr_similarity_index_pkey" PRIMARY KEY ("change_request_id")
);

-- CreateTable
CREATE TABLE "dev_unix_account" (
    "user_id" VARCHAR(255) NOT NULL,
    "unix_account" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "dev_unix_account_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "clients_name_idx" ON "clients"("name");

-- CreateIndex
CREATE INDEX "clients_is_active_idx" ON "clients"("is_active");

-- CreateIndex
CREATE INDEX "customers_client_id_idx" ON "customers"("client_id");

-- CreateIndex
CREATE INDEX "customers_is_active_idx" ON "customers"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "customers_client_id_name_key" ON "customers"("client_id", "name");

-- CreateIndex
CREATE INDEX "products_customer_id_idx" ON "products"("customer_id");

-- CreateIndex
CREATE INDEX "products_is_active_idx" ON "products"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "products_customer_id_name_key" ON "products"("customer_id", "name");

-- CreateIndex
CREATE INDEX "projects_product_id_idx" ON "projects"("product_id");

-- CreateIndex
CREATE INDEX "projects_is_active_idx" ON "projects"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "projects_product_id_name_key" ON "projects"("product_id", "name");

-- CreateIndex
CREATE INDEX "repositories_project_id_idx" ON "repositories"("project_id");

-- CreateIndex
CREATE INDEX "repositories_is_active_idx" ON "repositories"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_project_id_name_key" ON "repositories"("project_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "agents_name_key" ON "agents"("name");

-- CreateIndex
CREATE INDEX "agents_type_idx" ON "agents"("type");

-- CreateIndex
CREATE INDEX "agents_is_active_idx" ON "agents"("is_active");

-- CreateIndex
CREATE INDEX "agents_family_idx" ON "agents"("family");

-- CreateIndex
CREATE INDEX "activities_mode_idx" ON "activities"("mode");

-- CreateIndex
CREATE INDEX "activities_role_idx" ON "activities"("role");

-- CreateIndex
CREATE INDEX "activity_agents_activity_type_idx" ON "activity_agents"("activity_type");

-- CreateIndex
CREATE INDEX "activity_agents_scope_level_scope_id_idx" ON "activity_agents"("scope_level", "scope_id");

-- CreateIndex
CREATE INDEX "activity_agents_scoped_client_id_idx" ON "activity_agents"("scoped_client_id");

-- CreateIndex
CREATE INDEX "activity_agents_scoped_customer_id_idx" ON "activity_agents"("scoped_customer_id");

-- CreateIndex
CREATE INDEX "activity_agents_scoped_repository_id_idx" ON "activity_agents"("scoped_repository_id");

-- CreateIndex
CREATE INDEX "activity_agents_scoped_change_request_id_idx" ON "activity_agents"("scoped_change_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "activity_agents_activity_type_scope_level_scope_id_key" ON "activity_agents"("activity_type", "scope_level", "scope_id");

-- CreateIndex
CREATE INDEX "change_requests_repository_id_idx" ON "change_requests"("repository_id");

-- CreateIndex
CREATE INDEX "change_requests_status_idx" ON "change_requests"("status");

-- CreateIndex
CREATE INDEX "change_requests_created_by_idx" ON "change_requests"("created_by");

-- CreateIndex
CREATE INDEX "change_requests_created_at_idx" ON "change_requests"("created_at" DESC);

-- CreateIndex
CREATE INDEX "change_requests_repository_id_kind_idx" ON "change_requests"("repository_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "change_requests_repository_id_cr_number_key" ON "change_requests"("repository_id", "cr_number");

-- CreateIndex
CREATE INDEX "fleet_state_customer_id_idx" ON "fleet_state"("customer_id");

-- CreateIndex
CREATE INDEX "fleet_state_status_idx" ON "fleet_state"("status");

-- CreateIndex
CREATE INDEX "fleet_state_last_event_at_idx" ON "fleet_state"("last_event_at");

-- CreateIndex
CREATE INDEX "implementation_phases_change_request_id_idx" ON "implementation_phases"("change_request_id");

-- CreateIndex
CREATE INDEX "implementation_phases_status_idx" ON "implementation_phases"("status");

-- CreateIndex
CREATE UNIQUE INDEX "implementation_phases_change_request_id_phase_number_genera_key" ON "implementation_phases"("change_request_id", "phase_number", "generation");

-- CreateIndex
CREATE INDEX "activity_records_change_request_id_idx" ON "activity_records"("change_request_id");

-- CreateIndex
CREATE INDEX "activity_records_phase_id_idx" ON "activity_records"("phase_id");

-- CreateIndex
CREATE INDEX "activity_records_activity_type_idx" ON "activity_records"("activity_type");

-- CreateIndex
CREATE INDEX "activity_records_status_idx" ON "activity_records"("status");

-- CreateIndex
CREATE INDEX "activity_records_agent_id_idx" ON "activity_records"("agent_id");

-- CreateIndex
CREATE INDEX "activity_records_created_at_idx" ON "activity_records"("created_at" DESC);

-- CreateIndex
CREATE INDEX "step_comments_activity_record_id_idx" ON "step_comments"("activity_record_id");

-- CreateIndex
CREATE INDEX "step_comments_change_request_id_idx" ON "step_comments"("change_request_id");

-- CreateIndex
CREATE INDEX "step_comments_created_at_idx" ON "step_comments"("created_at" DESC);

-- CreateIndex
CREATE INDEX "agent_sessions_activity_record_id_idx" ON "agent_sessions"("activity_record_id");

-- CreateIndex
CREATE INDEX "agent_sessions_agent_id_idx" ON "agent_sessions"("agent_id");

-- CreateIndex
CREATE INDEX "agent_sessions_prompt_hash_idx" ON "agent_sessions"("prompt_hash");

-- CreateIndex
CREATE INDEX "agent_sessions_started_at_idx" ON "agent_sessions"("started_at" DESC);

-- CreateIndex
CREATE INDEX "agent_turns_agent_session_id_idx" ON "agent_turns"("agent_session_id");

-- CreateIndex
CREATE INDEX "agent_turns_activity_record_id_idx" ON "agent_turns"("activity_record_id");

-- CreateIndex
CREATE INDEX "agent_turns_change_request_id_idx" ON "agent_turns"("change_request_id");

-- CreateIndex
CREATE INDEX "agent_turns_correlation_id_idx" ON "agent_turns"("correlation_id");

-- CreateIndex
CREATE INDEX "agent_turns_created_at_idx" ON "agent_turns"("created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_recipient_user_id_idx" ON "notifications"("recipient_user_id");

-- CreateIndex
CREATE INDEX "notifications_change_request_id_idx" ON "notifications"("change_request_id");

-- CreateIndex
CREATE INDEX "notifications_is_read_idx" ON "notifications"("is_read");

-- CreateIndex
CREATE INDEX "notifications_created_at_idx" ON "notifications"("created_at" DESC);

-- CreateIndex
CREATE INDEX "interactive_tickets_change_request_id_status_idx" ON "interactive_tickets"("change_request_id", "status");

-- CreateIndex
CREATE INDEX "interactive_tickets_change_request_id_phase_id_activity_typ_idx" ON "interactive_tickets"("change_request_id", "phase_id", "activity_type", "step_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "event_log_event_id_key" ON "event_log"("event_id");

-- CreateIndex
CREATE INDEX "event_log_event_type_idx" ON "event_log"("event_type");

-- CreateIndex
CREATE INDEX "event_log_entity_type_entity_id_idx" ON "event_log"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "event_log_change_request_id_idx" ON "event_log"("change_request_id");

-- CreateIndex
CREATE INDEX "event_log_correlation_id_idx" ON "event_log"("correlation_id");

-- CreateIndex
CREATE INDEX "event_log_created_at_idx" ON "event_log"("created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "dev_unix_account_unix_account_key" ON "dev_unix_account"("unix_account");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_activity_type_fkey" FOREIGN KEY ("activity_type") REFERENCES "activities"("activity_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_scoped_client_id_fkey" FOREIGN KEY ("scoped_client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_scoped_customer_id_fkey" FOREIGN KEY ("scoped_customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_scoped_repository_id_fkey" FOREIGN KEY ("scoped_repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_agents" ADD CONSTRAINT "activity_agents_scoped_change_request_id_fkey" FOREIGN KEY ("scoped_change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fleet_state" ADD CONSTRAINT "fleet_state_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "implementation_phases" ADD CONSTRAINT "implementation_phases_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_records" ADD CONSTRAINT "activity_records_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_records" ADD CONSTRAINT "activity_records_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "implementation_phases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_records" ADD CONSTRAINT "activity_records_activity_type_fkey" FOREIGN KEY ("activity_type") REFERENCES "activities"("activity_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_records" ADD CONSTRAINT "activity_records_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_comments" ADD CONSTRAINT "step_comments_activity_record_id_fkey" FOREIGN KEY ("activity_record_id") REFERENCES "activity_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_comments" ADD CONSTRAINT "step_comments_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_activity_record_id_fkey" FOREIGN KEY ("activity_record_id") REFERENCES "activity_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_turns" ADD CONSTRAINT "agent_turns_agent_session_id_fkey" FOREIGN KEY ("agent_session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_turns" ADD CONSTRAINT "agent_turns_activity_record_id_fkey" FOREIGN KEY ("activity_record_id") REFERENCES "activity_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interactive_tickets" ADD CONSTRAINT "interactive_tickets_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_session_events" ADD CONSTRAINT "agent_session_events_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "interactive_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_log" ADD CONSTRAINT "event_log_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cr_similarity_index" ADD CONSTRAINT "cr_similarity_index_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Cosine distance is what PgVectorSimilarityIndex orders by (`<=>`).
-- Prisma emits the table (the vector column is `Unsupported`) but cannot
-- emit this index, so it is stated here by hand.
CREATE INDEX IF NOT EXISTS "cr_similarity_index_embedding_idx"
    ON "cr_similarity_index" USING hnsw ("embedding" vector_cosine_ops);
