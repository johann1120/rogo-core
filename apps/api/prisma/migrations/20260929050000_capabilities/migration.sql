-- One functional area across repositories (_plans/initiatives-and-epics/detailed-design-stage4.md, 10).
--
-- Schema `capabilities`: a capability of a customer, and its members, each a functional area of
-- one of the customer's repositories. A functional area belongs to one capability at most (the
-- unique key); that a member's ancestor or descendant is no member of another is the service's
-- rule, since the code map is not in the database. Repository and customer ids are plain ids.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "capabilities";

-- CreateTable
CREATE TABLE "capabilities"."capabilities" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "purpose" VARCHAR(600),
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "capabilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capabilities"."members" (
    "capability_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "functional_area_id" VARCHAR(64) NOT NULL,

    CONSTRAINT "members_pkey" PRIMARY KEY ("capability_id","repository_id","functional_area_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "capabilities_customer_id_name_key" ON "capabilities"."capabilities"("customer_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "members_repository_id_functional_area_id_key" ON "capabilities"."members"("repository_id", "functional_area_id");

-- AddForeignKey
ALTER TABLE "capabilities"."members" ADD CONSTRAINT "members_capability_id_fkey" FOREIGN KEY ("capability_id") REFERENCES "capabilities"."capabilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- A name says something.
ALTER TABLE "capabilities"."capabilities" ADD CONSTRAINT "capabilities_name_not_blank"
  CHECK (length(trim(name)) > 0);
