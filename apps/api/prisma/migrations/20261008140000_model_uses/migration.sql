-- Model uses (_plans/jev/jev-pilots-implementation.md 2.10): a named place in Rogo that calls a
-- model directly, not through an agent (`decide.park_triage`, …), with the model entry it calls
-- (null: none) and its fallbacks, entry ids in order, chosen on the Model uses admin page.
-- `updated_by` is the actor that chose it, `seed` for the seed's own rows, which a re-seed never
-- overwrites once an operator changed them. Global, beside `model_entries`; an entry a use names
-- cannot be removed under it (RESTRICT). Prisma does not model the cap on fallbacks at the end.

-- CreateTable
CREATE TABLE "model_uses" (
    "use_id" VARCHAR(100) NOT NULL,
    "entry_id" UUID,
    "fallback_entry_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by" VARCHAR(255) NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "model_uses_pkey" PRIMARY KEY ("use_id")
);

-- AddForeignKey
ALTER TABLE "model_uses" ADD CONSTRAINT "model_uses_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "model_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- At most two fallbacks.
ALTER TABLE "model_uses" ADD CONSTRAINT "model_uses_fallbacks_check"
  CHECK (cardinality("fallback_entry_ids") <= 2);
