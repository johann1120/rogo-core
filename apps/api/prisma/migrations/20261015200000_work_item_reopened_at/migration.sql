-- When a work item last reopened (_plans/work-tracking-agent-interface.md, 4.3).
--
-- Schema `work_items`:
-- - `items.reopened_at`: when the work item last left Done or Canceled for To Do or In Progress;
--   null if it never did. The work signal watch keys `ready_to_close` on it, so a reopened item
--   that is ready to close signals again while an edit of a ready one does not.
-- - the trigger `items_reopened_at` sets it on the status write itself, whatever path makes it
--   (an edit, a status move, a guarded completion), to the write's version (`updated_at`); the
--   fake store applies the same rule (`store-rules.ts`, `reopenedAtOf`).

-- AlterTable
ALTER TABLE "work_items"."items" ADD COLUMN "reopened_at" TIMESTAMPTZ;

-- CreateFunction
CREATE OR REPLACE FUNCTION "work_items"."items_set_reopened_at"() RETURNS trigger AS $$
BEGIN
  NEW.reopened_at := NEW.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- CreateTrigger
CREATE TRIGGER "items_reopened_at"
  BEFORE UPDATE OF "status" ON "work_items"."items"
  FOR EACH ROW
  WHEN (OLD.status IN ('done', 'canceled') AND NEW.status IN ('todo', 'in_progress'))
  EXECUTE FUNCTION "work_items"."items_set_reopened_at"();
