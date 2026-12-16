-- Work items created by a system (_plans/initiatives-and-epics/detailed-design-stage4.md, 11).
--
-- Schema `identity`: the systems that may call the api with an Auth0 machine token, each by its
-- client id and the one customer it files for. Rogo's own (the Dispatcher, seeded) is built in
-- and has neither. Every id pointing outside `identity` is a plain id with no foreign key.
-- `work_items.items` records who created each work item: `created_by_kind` (every row from
-- before is a person's) and `created_by_system_id`, a plain id into `identity.systems`.
-- `created_by` keeps the actor id: a person's sub, or `system:<id>`.
--
-- The CHECKs at the end are written by hand: Prisma does not model them.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "identity";

-- AlterTable
ALTER TABLE "work_items"."items" ADD COLUMN     "created_by_kind" VARCHAR(10) NOT NULL DEFAULT 'person',
ADD COLUMN     "created_by_system_id" UUID;

-- CreateTable
CREATE TABLE "identity"."systems" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "auth0_client_id" TEXT,
    "customer_id" UUID,
    "built_in" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "systems_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "systems_auth0_client_id_key" ON "identity"."systems"("auth0_client_id");

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "work_items"."items" ADD CONSTRAINT "items_created_by_kind_known"
  CHECK (created_by_kind IN ('person', 'system'));
-- A system's id is set exactly when a system created it.
ALTER TABLE "work_items"."items" ADD CONSTRAINT "items_created_by_system_iff_system"
  CHECK ((created_by_kind = 'system') = (created_by_system_id IS NOT NULL));
ALTER TABLE "identity"."systems" ADD CONSTRAINT "systems_name_not_blank"
  CHECK (btrim(name) <> '');
-- A registered system has a client id and a customer; Rogo's own has neither.
ALTER TABLE "identity"."systems" ADD CONSTRAINT "systems_built_in_or_registered"
  CHECK (
    built_in = (auth0_client_id IS NULL)
    AND built_in = (customer_id IS NULL)
  );
-- A machine token's subject is `<client id>@clients`: the id itself is never blank and has no @.
ALTER TABLE "identity"."systems" ADD CONSTRAINT "systems_client_id_plain"
  CHECK (auth0_client_id IS NULL OR (btrim(auth0_client_id) <> '' AND strpos(auth0_client_id, '@') = 0));
