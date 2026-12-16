-- AlterTable
ALTER TABLE "organization"."projects" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "organization"."project_write_receipts" (
    "customer_id" UUID NOT NULL,
    "op_id" TEXT NOT NULL,
    "payload_digest" VARCHAR(64) NOT NULL,
    "answer" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_write_receipts_pkey" PRIMARY KEY ("customer_id","op_id")
);


-- Legacy project routes remain live. Any writer advances the optimistic version.
CREATE FUNCTION organization.advance_project_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_version BEFORE UPDATE ON organization.projects
FOR EACH ROW EXECUTE FUNCTION organization.advance_project_version();
