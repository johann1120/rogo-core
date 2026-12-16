-- Attachments (_plans/target-chat-and-attachments.md, 1.1).
--
-- Schema `attachments`: a file a person pasted, dropped or picked, under its customer
-- (`files`), and what it belongs to (`links`, one row per file, owner kind and owner). A file is
-- referenced, not owned. `unreferenced_since` is set at upload and when the last link goes and
-- cleared by a link; the sweep deletes a file unreferenced for a day, one pass at a time under the
-- lease row in `settings`. Bytes live on disk at `$DATA_DIR/attachments/<id>`. Customer and owner
-- ids are plain ids.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "attachments";

-- CreateTable
CREATE TABLE "attachments"."files" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "filename" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unreferenced_since" TIMESTAMPTZ,

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments"."links" (
    "attachment_id" UUID NOT NULL,
    "owner_kind" VARCHAR(40) NOT NULL,
    "owner_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "links_pkey" PRIMARY KEY ("attachment_id","owner_kind","owner_id")
);

-- CreateTable
CREATE TABLE "attachments"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "files_unreferenced_since_idx" ON "attachments"."files"("unreferenced_since");

-- CreateIndex
CREATE INDEX "files_customer_id_idx" ON "attachments"."files"("customer_id");

-- CreateIndex
CREATE INDEX "links_owner_kind_owner_id_idx" ON "attachments"."links"("owner_kind", "owner_id");

-- AddForeignKey
ALTER TABLE "attachments"."links" ADD CONSTRAINT "links_attachment_id_fkey" FOREIGN KEY ("attachment_id") REFERENCES "attachments"."files"("id") ON DELETE CASCADE ON UPDATE CASCADE;
