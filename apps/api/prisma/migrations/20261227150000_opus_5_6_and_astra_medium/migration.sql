UPDATE "agent_execution"."agents"
SET "model" = 'claude-opus-5-6',
    "effort" = 'medium',
    "description" = replace("description", 'Opus 5.5', 'Opus 5.6'),
    "updated_at" = CURRENT_TIMESTAMP
WHERE "harness" = 'claude_code' AND "model" = 'claude-opus-5-5';

UPDATE "agent_execution"."agents"
SET "subscription_fallbacks" = replace("subscription_fallbacks"::text, '-claude-opus-5-5"', '-claude-opus-5-6"')::jsonb,
    "description" = replace("description", 'Opus 5.5', 'Opus 5.6'),
    "updated_at" = CURRENT_TIMESTAMP
WHERE "subscription_fallbacks"::text LIKE '%-claude-opus-5-5"%';

UPDATE "agent_execution"."activity_agents"
SET "agent_id" = CASE
      WHEN "activity_type" IN ('detailed_design', 'developer')
        THEN '00000000-0000-4000-8000-000000000048'::uuid
      ELSE '00000000-0000-4000-8000-000000000049'::uuid
    END,
    "updated_at" = CURRENT_TIMESTAMP
WHERE "agent_id" = '00000000-0000-4000-8000-00000000004e';

DELETE FROM "agent_execution"."activity_agent_panel_members" AS fast
WHERE fast."agent_id" = '00000000-0000-4000-8000-00000000004e'
  AND EXISTS (
    SELECT 1 FROM "agent_execution"."activity_agent_panel_members" AS seat
    WHERE seat."activity_agent_id" = fast."activity_agent_id"
      AND seat."agent_id" = '00000000-0000-4000-8000-000000000049'
  );

UPDATE "agent_execution"."activity_agent_panel_members"
SET "agent_id" = '00000000-0000-4000-8000-000000000049'
WHERE "agent_id" = '00000000-0000-4000-8000-00000000004e';

UPDATE "agent_execution"."agents"
SET "is_active" = false, "updated_at" = CURRENT_TIMESTAMP
WHERE "id" = '00000000-0000-4000-8000-00000000004e';

DELETE FROM "agent_execution"."agents" AS agent
WHERE agent."id" = '00000000-0000-4000-8000-00000000004e'
  AND NOT EXISTS (SELECT 1 FROM "agent_execution"."agent_sessions" WHERE "agent_id" = agent."id")
  AND NOT EXISTS (SELECT 1 FROM "change_requests"."activity_records" WHERE "agent_id" = agent."id");
