-- CreateTable
CREATE TABLE "platform"."person_preferences" (
    "sub" TEXT NOT NULL,
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "person_preferences_pkey" PRIMARY KEY ("sub","key")
);

-- CreateTable
CREATE TABLE "platform"."person_preference_receipts" (
    "sub" TEXT NOT NULL,
    "op_id" TEXT NOT NULL,
    "key" VARCHAR(80) NOT NULL,
    "payload_digest" VARCHAR(64) NOT NULL,
    "answer" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_preference_receipts_pkey" PRIMARY KEY ("sub","op_id")
);

