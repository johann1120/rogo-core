-- _plans/one-cr-store.md, Phase 9.6: design decisions are repository precedent, kept per repository
-- through the CR store's decisions (`ICrStore.decisions`), not as CR facts. Every revision of a
-- decision file (`_rogo/decisions/<id>.md`) is a row: a change request's write on its branch
-- (`change_request_id`, no `landed_sha`), or the file as the repository held it at a commit,
-- imported there (`landed_sha`). Plain ids, no foreign keys: a decision outlives its change request.
-- Nothing is backfilled here: the repository's existing `_rogo/decisions/` set is imported from git
-- (`pnpm --filter @rogo/api decisions:import`, once per box), and any branch base not imported yet
-- is imported the first time a run reads its decisions.

CREATE TABLE "governance"."design_decision_revisions" (
    "id" UUID NOT NULL,
    "seq" SERIAL NOT NULL,
    "repository_id" UUID NOT NULL,
    "decision_id" VARCHAR(200) NOT NULL,
    "content" TEXT NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "change_request_id" UUID,
    "landed_sha" VARCHAR(64),
    "op_id" VARCHAR(400) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "design_decision_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "design_decision_revisions_side_check" CHECK (
        ("change_request_id" IS NOT NULL AND "landed_sha" IS NULL)
        OR ("change_request_id" IS NULL AND "landed_sha" IS NOT NULL))
);

CREATE UNIQUE INDEX "design_decision_revisions_seq_key"
    ON "governance"."design_decision_revisions"("seq");
CREATE UNIQUE INDEX "design_decision_revisions_repository_id_op_id_key"
    ON "governance"."design_decision_revisions"("repository_id", "op_id");
CREATE INDEX "design_decision_revisions_repository_id_decision_id_seq_idx"
    ON "governance"."design_decision_revisions"("repository_id", "decision_id", "seq");

CREATE TABLE "governance"."design_decision_imports" (
    "repository_id" UUID NOT NULL,
    "sha" VARCHAR(64) NOT NULL,
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "design_decision_imports_pkey" PRIMARY KEY ("repository_id", "sha")
);
