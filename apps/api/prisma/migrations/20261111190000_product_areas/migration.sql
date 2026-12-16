CREATE TABLE "product"."areas" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "customer_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "is_general" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "areas_id_customer_id_project_id_key" ON "product"."areas"("id", "customer_id", "project_id");
CREATE UNIQUE INDEX "areas_customer_id_project_id_title_key" ON "product"."areas"("customer_id", "project_id", "title");
CREATE UNIQUE INDEX "areas_one_general_per_project" ON "product"."areas"("customer_id", "project_id") WHERE "is_general";
INSERT INTO "product"."areas" ("customer_id", "project_id", "title", "is_general")
SELECT DISTINCT "customer_id", "project_id", 'General', true FROM "product"."features";
ALTER TABLE "product"."features" ADD COLUMN "area_id" UUID;
UPDATE "product"."features" AS f SET "area_id" = a."id"
FROM "product"."areas" AS a WHERE a."customer_id" = f."customer_id" AND a."project_id" = f."project_id" AND a."is_general";
ALTER TABLE "product"."features" ALTER COLUMN "area_id" SET NOT NULL;
ALTER TABLE "product"."features" ADD CONSTRAINT "features_area_id_customer_id_project_id_fkey"
FOREIGN KEY ("area_id", "customer_id", "project_id") REFERENCES "product"."areas"("id", "customer_id", "project_id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "features_area_id_idx" ON "product"."features"("area_id");
