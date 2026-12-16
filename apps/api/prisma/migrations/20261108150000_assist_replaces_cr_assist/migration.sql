-- intake-reruns-and-ask-about-intake 4.4 (decision 1) — "Ask about this CR" becomes the first
-- start of the Ask framework: one purpose and one activity, `assist`, for every Ask. The CR
-- assistant's activity, `cr_assist`, is dead (`activities/dead-levels/definitions.ts`); its row
-- stays, as every retired type's does.
--
-- 1. The `assist` activity row, so the assignments below can name it before the seed runs
--    (migrations run before the seed, which then upserts the row from the registry).
-- 2. Every `cr_assist` assignment, at every scope and level, moves to `assist` — unless the same
--    scope and level already has an `assist` row (one somebody set after this code shipped), which
--    wins; the `cr_assist` row left beside it is then dropped. A panel's members move with its row
--    (they hang off the row's id, not its activity type).
-- 3. Every CR assistant conversation becomes an Ask on its CR: `purpose` and `activity_type`
--    `assist`, and its ref gains the start (`kind: 'cr'`, `subjectId` its CR) and the window's
--    title. Its `session_key` is NOT rewritten (`cr-assist:<id>`): the hosted resume anchor and the
--    transcript (`agent_session_events`, by key) live under it, and the `assist` purpose resolves
--    the legacy prefix (`ConversationPurpose.legacyKeyPrefixes`). Its `type` stays
--    `change_request`, the `cr` start's.
--
-- Data only: no schema change. Idempotent: a second run moves nothing.

INSERT INTO "change_requests"."activities"
  ("activity_type", "display_name", "description", "mode", "role", "output_shape",
   "context_requirements", "structured_contract", "prompt_template_path", "sort_order",
   "is_active", "created_at")
SELECT 'assist', 'Ask', a."description", a."mode", a."role", a."output_shape",
       a."context_requirements", a."structured_contract", a."prompt_template_path",
       (SELECT COALESCE(MAX("sort_order"), 0) + 1 FROM "change_requests"."activities"),
       true, CURRENT_TIMESTAMP
FROM "change_requests"."activities" a
WHERE a."activity_type" = 'cr_assist'
ON CONFLICT ("activity_type") DO NOTHING;

-- An `assist` row already at the same scope and level wins: the `cr_assist` one beside it goes.
DELETE FROM "agent_execution"."activity_agents" old
WHERE old."activity_type" = 'cr_assist'
  AND EXISTS (
    SELECT 1 FROM "agent_execution"."activity_agents" new
    WHERE new."activity_type" = 'assist'
      AND new."scope_level" = old."scope_level"
      AND new."scope_id" IS NOT DISTINCT FROM old."scope_id"
      AND new."assurance_level" IS NOT DISTINCT FROM old."assurance_level"
  );

UPDATE "agent_execution"."activity_agents"
SET "activity_type" = 'assist',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "activity_type" = 'cr_assist'
  AND EXISTS (SELECT 1 FROM "change_requests"."activities" WHERE "activity_type" = 'assist');

UPDATE "agent_execution"."conversations"
SET "purpose" = 'assist',
    "activity_type" = 'assist',
    "ref" = "ref"
      || jsonb_build_object('kind', 'cr', 'subjectId', "ref"->>'changeRequestId')
      || CASE
           WHEN jsonb_typeof("ref"->'changeRequestNumber') = 'number'
             THEN jsonb_build_object('title', 'Ask about CR-' || ("ref"->>'changeRequestNumber'))
           ELSE '{}'::jsonb
         END
WHERE "purpose" = 'cr_assist'
  AND jsonb_typeof("ref"->'changeRequestId') = 'string';
