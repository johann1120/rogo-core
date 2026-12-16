-- CreateTable
CREATE TABLE "presets" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "model" VARCHAR(255) NOT NULL,
    "family" VARCHAR(64),
    "context_window" INTEGER,
    "description" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "presets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "presets_name_key" ON "presets"("name");
