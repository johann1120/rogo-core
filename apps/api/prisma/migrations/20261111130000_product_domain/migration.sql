-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "product";

-- CreateTable
CREATE TABLE "product"."features" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "archived_at" TIMESTAMPTZ,
    "converted_from_idea_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "features_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product"."ideas" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "converted_to_feature_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ideas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product"."descriptions" (
    "subject_kind" VARCHAR(20) NOT NULL,
    "subject_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "descriptions_pkey" PRIMARY KEY ("subject_kind","subject_id")
);

-- CreateTable
CREATE TABLE "product"."description_revisions" (
    "id" UUID NOT NULL,
    "subject_kind" VARCHAR(20) NOT NULL,
    "subject_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "by" TEXT NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "source_note_ids" UUID[],
    "op_id" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "description_revisions_pkey" PRIMARY KEY ("subject_kind","subject_id","revision")
);

-- CreateTable
CREATE TABLE "product"."notes" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "subject_kind" VARCHAR(20) NOT NULL,
    "subject_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "by" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product"."feature_work_items" (
    "work_item_id" UUID NOT NULL,
    "feature_id" UUID,
    "customer_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "by" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "feature_work_items_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "product"."receipts" (
    "customer_id" UUID NOT NULL,
    "op_id" TEXT NOT NULL,
    "command" VARCHAR(60) NOT NULL,
    "payload_digest" VARCHAR(64) NOT NULL,
    "answer" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receipts_pkey" PRIMARY KEY ("customer_id","op_id")
);

-- CreateTable
CREATE TABLE "product"."attachment_ops" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "op" VARCHAR(20) NOT NULL,
    "file_ids" UUID[],
    "from_kind" VARCHAR(30),
    "from_id" UUID,
    "to_kind" VARCHAR(30),
    "to_id" UUID,
    "op_id" TEXT NOT NULL,
    "done_at" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachment_ops_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "features_customer_id_project_id_idx" ON "product"."features"("customer_id", "project_id");

-- CreateIndex
CREATE INDEX "ideas_customer_id_project_id_idx" ON "product"."ideas"("customer_id", "project_id");

-- CreateIndex
CREATE INDEX "descriptions_customer_id_idx" ON "product"."descriptions"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "description_revisions_id_key" ON "product"."description_revisions"("id");

-- CreateIndex
CREATE INDEX "description_revisions_customer_id_idx" ON "product"."description_revisions"("customer_id");

-- CreateIndex
CREATE INDEX "notes_subject_kind_subject_id_created_at_idx" ON "product"."notes"("subject_kind", "subject_id", "created_at");

-- CreateIndex
CREATE INDEX "notes_customer_id_idx" ON "product"."notes"("customer_id");

-- CreateIndex
CREATE INDEX "feature_work_items_feature_id_idx" ON "product"."feature_work_items"("feature_id");

-- CreateIndex
CREATE INDEX "feature_work_items_customer_id_idx" ON "product"."feature_work_items"("customer_id");

-- CreateIndex
CREATE INDEX "attachment_ops_done_at_created_at_idx" ON "product"."attachment_ops"("done_at", "created_at");

-- CreateIndex
CREATE INDEX "attachment_ops_customer_id_to_id_idx" ON "product"."attachment_ops"("customer_id", "to_id");

-- AddForeignKey
ALTER TABLE "product"."feature_work_items" ADD CONSTRAINT "feature_work_items_feature_id_fkey" FOREIGN KEY ("feature_id") REFERENCES "product"."features"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The shared subject registry is closed; reject unknown kinds at the storage boundary too.
ALTER TABLE product.descriptions ADD CONSTRAINT descriptions_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea'));
ALTER TABLE product.description_revisions ADD CONSTRAINT description_revisions_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea'));
ALTER TABLE product.notes ADD CONSTRAINT notes_subject_kind_check CHECK (subject_kind IN ('product', 'project', 'feature', 'idea'));
ALTER TABLE product.description_revisions ADD CONSTRAINT description_revisions_source_check CHECK (source IN ('person', 'ask'));
ALTER TABLE product.attachment_ops ADD CONSTRAINT attachment_ops_op_check CHECK (op IN ('link', 'unlink', 'relink'));
