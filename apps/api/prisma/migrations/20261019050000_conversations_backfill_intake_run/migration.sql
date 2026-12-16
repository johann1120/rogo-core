-- The base conversation's rows for the chats that existed before it
-- (_plans/mvp-rework/03-move-chats-onto-base.md, step 1.0). Data only: no structural change, so
-- `prisma migrate diff` shows no drift.
--
-- From here on a change request intake writes its row at start (both modes) and a conversation
-- about runs with itself; this one-time backfill gives every existing one its row, so
-- `GET /api/conversations/:id` answers a pre-switch intake or run conversation too. The id is the
-- domain id (the base's id rule), so nothing points anywhere new. Re-runnable:
-- `ON CONFLICT (id) DO NOTHING`.
--
-- Intakes: purpose `cr_intake`, subject the work item. Ended ones (approved, closed, cancelled,
-- failed — the intake's join rule's ended set) land closed, `closed_at` their last update. The
-- intake stores no agent, so `agent_id` is null; a headless intake never had a session, so its
-- `session_key` is null (the base still derives `cr-intake:<id>` for its room). A hosted intake's
-- key is `cr-intake:<id>` whether a session holds it now or not.

INSERT INTO "agent_execution"."conversations"
  ("id", "purpose", "type", "ref", "customer_id", "opened_by", "activity_type", "agent_id",
   "session_key", "state", "created_at", "last_activity_at", "closed_at")
SELECT
  i."id",
  'cr_intake',
  'work_item',
  jsonb_build_object('workItemId', i."work_item_id"),
  i."customer_id",
  i."created_by",
  'cr_intake',
  NULL,
  CASE WHEN i."mode" = 'auto_session' THEN 'cr-intake:' || i."id"::text ELSE NULL END,
  CASE WHEN i."status" IN ('approved', 'closed', 'cancelled', 'failed') THEN 'closed' ELSE 'open' END,
  i."created_at",
  i."updated_at",
  CASE WHEN i."status" IN ('approved', 'closed', 'cancelled', 'failed') THEN i."updated_at" ELSE NULL END
FROM "cr_intake"."intakes" i
ON CONFLICT ("id") DO NOTHING;

-- Conversations about runs: purpose `run_conversation`, subject the run records. The opener is the
-- asker's id as `actorId` spells it (a person's or the operator's `sub`, `system:<id>`), a step's
-- or a service's in the same shape. A closed one lands closed with its own `closed_at`.

INSERT INTO "agent_execution"."conversations"
  ("id", "purpose", "type", "ref", "customer_id", "opened_by", "activity_type", "agent_id",
   "session_key", "state", "created_at", "last_activity_at", "closed_at")
SELECT
  c."id",
  'run_conversation',
  'run_record',
  jsonb_build_object('recordIds', c."record_ids", 'changeRequestId', c."change_request_id"),
  c."customer_id",
  CASE c."asker_kind"
    WHEN 'person' THEN c."asker"->>'sub'
    WHEN 'operator' THEN c."asker"->>'sub'
    WHEN 'system' THEN 'system:' || (c."asker"->>'systemId')
    WHEN 'step' THEN 'step:' || (c."asker"->>'activityRecordId')
    WHEN 'service' THEN 'service:' || (c."asker"->>'name')
    ELSE NULL
  END,
  'run_conversation',
  c."agent_id",
  c."session_key",
  CASE WHEN c."state" = 'closed' THEN 'closed' ELSE 'open' END,
  c."created_at",
  COALESCE(c."closed_at", c."created_at"),
  CASE WHEN c."state" = 'closed' THEN COALESCE(c."closed_at", c."created_at") ELSE NULL END
FROM "run_analysis"."conversations" c
ON CONFLICT ("id") DO NOTHING;
