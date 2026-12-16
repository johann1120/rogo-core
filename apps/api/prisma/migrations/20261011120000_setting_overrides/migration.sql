-- Setting overrides (_plans/settings-registry/settings-registry.md, 1.2 and 2.3): the database
-- value of a setting declared in code, at one scope — global, a customer or a repository. Global
-- is `scope_level 'global'` with `scope_id` NULL, as `activity_agents` stores it. The scope id is
-- polymorphic: no foreign key, and a deleted customer's or repository's rows stay (reported as
-- orphaned). Every set and reset is written to `event_log` (entity type `setting`) in the same
-- transaction; there is no history table.
--
-- Written by hand on top of Prisma's DDL — keep them when the schema is ever re-baselined:
-- - the unique index is NULLS NOT DISTINCT (Postgres 15+), so global, whose scope id is NULL,
--   holds one row per key too. Prisma models the index (`@@unique([key, scopeLevel, scopeId])`)
--   but not the NULLS clause, and its diff does not compare it;
-- - the CHECKs at the end: the closed set of scope levels, and a scope id exactly when the level
--   is not global.

-- CreateTable
CREATE TABLE "setting_overrides" (
    "id" UUID NOT NULL,
    "key" VARCHAR(200) NOT NULL,
    "scope_level" VARCHAR(20) NOT NULL,
    "scope_id" UUID,
    "value" JSONB NOT NULL,
    "changed_by" VARCHAR(255) NOT NULL,
    "changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "setting_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (NULLS NOT DISTINCT added by hand)
CREATE UNIQUE INDEX "setting_overrides_key_scope_level_scope_id_key" ON "setting_overrides"("key", "scope_level", "scope_id") NULLS NOT DISTINCT;


-- The scope levels an override may be stored at (`SETTING_SCOPE_LEVELS`).
ALTER TABLE "setting_overrides" ADD CONSTRAINT "setting_overrides_scope_level_check"
  CHECK ("scope_level" IN ('global', 'customer', 'repository'));

-- One representation of global: no scope id, and every other level has one.
ALTER TABLE "setting_overrides" ADD CONSTRAINT "setting_overrides_scope_id_check"
  CHECK (("scope_level" = 'global') = ("scope_id" IS NULL));
