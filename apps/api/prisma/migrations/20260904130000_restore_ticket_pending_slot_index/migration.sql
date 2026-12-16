-- Restore `interactive_tickets_pending_slot_key`, lost in the squash-rebaseline.
--
-- One PENDING ticket per (change_request, phase, activity, step_key). The
-- uniqueness can only live in SQL: Prisma cannot express a partial index, nor a
-- COALESCE over a nullable column — and a plain @@unique would be useless here,
-- because a NULL `phase_id` never collides with another NULL in Postgres, so
-- every CR-level ticket would slip past it.
--
-- `schema.prisma` carries a comment saying exactly this, ending "keep the SQL
-- when the schema is ever re-baselined". When the migrations were squashed into
-- `20260904000000_init` that is precisely what did not happen: the init file
-- creates the model's two plain indexes and nothing else, so the constraint
-- existed only as prose.
--
-- The effect was invisible on any database that predated the squash — it still
-- had the index — and appeared only on a FRESH one: `TicketSlotOccupiedError`
-- stopped being raised, duplicate pending tickets could be created for one slot,
-- and the live-workflow e2e specs that park on a human ticket hung.
--
-- IF NOT EXISTS so an older database that still carries the index is a no-op.
CREATE UNIQUE INDEX IF NOT EXISTS "interactive_tickets_pending_slot_key"
  ON "interactive_tickets" (
    "change_request_id",
    (COALESCE("phase_id"::text, '')),
    "activity_type",
    "step_key"
  )
  WHERE "status" = 'pending';
