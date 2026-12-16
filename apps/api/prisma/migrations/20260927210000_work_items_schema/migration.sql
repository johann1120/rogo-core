-- The work items feature's schema, named after it: `pm` becomes `work_items`,
-- and its tables lose the prefix the schema already gives
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4a).
--
-- Renamed in place: no row moves, and constraints, indexes and foreign keys
-- follow their tables. Their names are renamed too, to the ones Prisma derives
-- from the new table names, so the next `prisma migrate dev` sees no drift.
-- 20260927100000_product_management stays as it ran: an applied migration is
-- history.

-- Prisma creates every schema the datasource lists before it applies
-- migrations (a `migrate reset` always does), so `work_items` can already be
-- there, empty. Dropped without CASCADE: a `work_items` holding anything stops
-- the migration instead of being lost.
DROP SCHEMA IF EXISTS "work_items";

ALTER SCHEMA "pm" RENAME TO "work_items";

-- work_items → items
ALTER TABLE "work_items"."work_items" RENAME TO "items";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_pkey" TO "items_pkey";
ALTER INDEX "work_items"."work_items_customer_id_kind_idx" RENAME TO "items_customer_id_kind_idx";
ALTER INDEX "work_items"."work_items_initiative_id_idx" RENAME TO "items_initiative_id_idx";
ALTER INDEX "work_items"."work_items_duplicate_of_id_idx" RENAME TO "items_duplicate_of_id_idx";
ALTER INDEX "work_items"."work_items_customer_id_number_key" RENAME TO "items_customer_id_number_key";
ALTER INDEX "work_items"."work_items_id_kind_key" RENAME TO "items_id_kind_key";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_initiative_id_fkey" TO "items_initiative_id_fkey";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_duplicate_of_id_fkey" TO "items_duplicate_of_id_fkey";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_initiative_only_on_epic" TO "items_initiative_only_on_epic";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_cancel_reason_when_canceled" TO "items_cancel_reason_when_canceled";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_duplicate_of_when_duplicate" TO "items_duplicate_of_when_duplicate";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_cannot_reproduce_only_on_bug" TO "items_cannot_reproduce_only_on_bug";
ALTER TABLE "work_items"."items" RENAME CONSTRAINT "work_items_not_duplicate_of_self" TO "items_not_duplicate_of_self";

-- work_item_projects → projects
ALTER TABLE "work_items"."work_item_projects" RENAME TO "projects";
ALTER TABLE "work_items"."projects" RENAME CONSTRAINT "work_item_projects_pkey" TO "projects_pkey";
ALTER TABLE "work_items"."projects" RENAME CONSTRAINT "work_item_projects_work_item_id_fkey" TO "projects_work_item_id_fkey";

-- work_item_functional_areas → functional_areas
ALTER TABLE "work_items"."work_item_functional_areas" RENAME TO "functional_areas";
ALTER TABLE "work_items"."functional_areas" RENAME CONSTRAINT "work_item_functional_areas_pkey" TO "functional_areas_pkey";
ALTER INDEX "work_items"."work_item_functional_areas_work_item_id_position_key" RENAME TO "functional_areas_work_item_id_position_key";
ALTER TABLE "work_items"."functional_areas" RENAME CONSTRAINT "work_item_functional_areas_work_item_id_fkey" TO "functional_areas_work_item_id_fkey";

-- work_item_counters → counters
ALTER TABLE "work_items"."work_item_counters" RENAME TO "counters";
ALTER TABLE "work_items"."counters" RENAME CONSTRAINT "work_item_counters_pkey" TO "counters_pkey";

-- initiatives, epics, requests, bugs and tech_debt keep their names.
