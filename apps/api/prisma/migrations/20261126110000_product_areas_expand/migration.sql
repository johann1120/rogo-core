-- Additive preparation only. Legacy content and links remain until the offline cutover.
-- AlterTable
ALTER TABLE "product"."areas" ADD COLUMN     "archived_at" TIMESTAMPTZ,
ADD COLUMN     "converted_from_idea_id" UUID,
ADD COLUMN     "parent_id" UUID,
ADD COLUMN     "product_id" UUID,
ALTER COLUMN "project_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "product"."work_items" (
    "work_item_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "by" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "work_items_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "product"."work_item_areas" (
    "work_item_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "by" TEXT NOT NULL,

    CONSTRAINT "work_item_areas_pkey" PRIMARY KEY ("work_item_id","area_id")
);

-- CreateTable
CREATE TABLE "product"."repositories" (
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("customer_id","product_id","repository_id")
);

-- CreateTable
CREATE TABLE "product"."area_mappings" (
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "functional_area_id" VARCHAR(255) NOT NULL,
    "revision" VARCHAR(255) NOT NULL,

    CONSTRAINT "area_mappings_pkey" PRIMARY KEY ("customer_id","product_id","repository_id","functional_area_id")
);

-- CreateIndex
CREATE INDEX "work_items_customer_id_product_id_idx" ON "product"."work_items"("customer_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_items_work_item_id_customer_id_product_id_key" ON "product"."work_items"("work_item_id", "customer_id", "product_id");

-- CreateIndex
CREATE INDEX "work_item_areas_area_id_idx" ON "product"."work_item_areas"("area_id");

-- CreateIndex
CREATE UNIQUE INDEX "area_mappings_area_id_repository_id_key" ON "product"."area_mappings"("area_id", "repository_id");

-- CreateIndex
CREATE INDEX "areas_customer_id_product_id_parent_id_idx" ON "product"."areas"("customer_id", "product_id", "parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "areas_id_customer_id_product_id_key" ON "product"."areas"("id", "customer_id", "product_id");

-- AddForeignKey
ALTER TABLE "product"."areas" ADD CONSTRAINT "areas_parent_id_customer_id_product_id_fkey" FOREIGN KEY ("parent_id", "customer_id", "product_id") REFERENCES "product"."areas"("id", "customer_id", "product_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "product"."work_item_areas" ADD CONSTRAINT "work_item_areas_work_item_id_customer_id_product_id_fkey" FOREIGN KEY ("work_item_id", "customer_id", "product_id") REFERENCES "product"."work_items"("work_item_id", "customer_id", "product_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "product"."work_item_areas" ADD CONSTRAINT "work_item_areas_area_id_customer_id_product_id_fkey" FOREIGN KEY ("area_id", "customer_id", "product_id") REFERENCES "product"."areas"("id", "customer_id", "product_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "product"."area_mappings" ADD CONSTRAINT "area_mappings_area_id_customer_id_product_id_fkey" FOREIGN KEY ("area_id", "customer_id", "product_id") REFERENCES "product"."areas"("id", "customer_id", "product_id") ON DELETE RESTRICT ON UPDATE NO ACTION;


-- A hierarchy edge requires product scope; roots may remain legacy until conversion.
ALTER TABLE product.areas ADD CONSTRAINT areas_parent_scope_check CHECK (parent_id IS NULL OR (product_id IS NOT NULL AND parent_id <> id));
ALTER TABLE product.work_items ADD CONSTRAINT work_items_version_check CHECK (version > 0);
ALTER TABLE product.descriptions DROP CONSTRAINT descriptions_subject_kind_check;
ALTER TABLE product.descriptions ADD CONSTRAINT descriptions_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea', 'area'));
ALTER TABLE product.description_revisions DROP CONSTRAINT description_revisions_subject_kind_check;
ALTER TABLE product.description_revisions ADD CONSTRAINT description_revisions_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea', 'area'));
ALTER TABLE product.notes DROP CONSTRAINT notes_subject_kind_check;
ALTER TABLE product.notes ADD CONSTRAINT notes_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea', 'area'));
ALTER TABLE platform.agent_action_requests DROP CONSTRAINT agent_action_requests_subject_kind_check;
ALTER TABLE platform.agent_action_requests ADD CONSTRAINT agent_action_requests_subject_kind_check CHECK (subject_kind IN ('change_request', 'work_item', 'product', 'project', 'feature', 'idea', 'area'));
