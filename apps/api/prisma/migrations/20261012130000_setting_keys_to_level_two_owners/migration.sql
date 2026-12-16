-- The settings registry's keys follow their owners onto the new functional-area list
-- (_plans/domain-refactor/00-tooling.md, 0.7.6 and 0.7.8): every key is `<level-2 id>.<name>`, and
-- the old level-2 ids are gone, so each key was renamed and carries its old key under `formerly`.
-- `formerly` alone would resolve a stored override, but a reset deletes only the current-key row
-- (`resetOverrideInTx`), so an override left under a former key would come back after a reset.
-- This moves every stored row to its current key:
--
--   1. `setting_overrides.key`: a row under an old key takes the new key, unless a row under the
--      new key already exists at that scope (only possible after a rollback window); the current
--      key wins there, as `resolve.ts` would have it, and the shadowed old-key row is deleted.
--   2. The history (`event_log`, entity type `setting`, keyed in `event_data.key`): the key is
--      renamed and the old one kept as `event_data.renamedFrom`, so the page's history of a
--      setting reads as one line.
--   3. A change request's frozen settings (`change_requests.settings_snapshot`, keyed by setting
--      key): each old key is renamed in place; where the snapshot already holds the new key, the
--      new key's value is kept and the old entry dropped. `frozen.ts` resolves a former key too, so
--      this is belt and braces for when `formerly` is pruned.
--
-- Idempotent: a second run finds no old key. `attachments.*` and `observability.*` keep their keys
-- (both ids are level 2 on the new list). Old -> new, one row per renamed key:

CREATE TEMP TABLE "setting_key_renames" ("old_key" VARCHAR(200) PRIMARY KEY, "new_key" VARCHAR(200) NOT NULL);
INSERT INTO "setting_key_renames" ("old_key", "new_key") VALUES
    ('analysing-runs.askTool',                                  'run-analysis.askTool'),
    ('analysing-runs.readBudget',                               'run-analysis.readBudget'),
    ('answering-a-live-session.idleTimeoutMs',                  'sessions.idleTimeoutMs'),
    ('answering-a-live-session.maxConcurrent',                  'sessions.maxConcurrent'),
    ('asking-a-model.defaultModel',                             'ask.defaultModel'),
    ('asking-a-model.timeoutMs',                                'ask.timeoutMs'),
    ('auditing-runs.sweepIntervalMs',                           'run-audit.sweepIntervalMs'),
    ('code-harnesses.agentTraceRetentionDays',                  'traces.agentTraceRetentionDays'),
    ('code-harnesses.agentTraceSweepIntervalMs',                'traces.agentTraceSweepIntervalMs'),
    ('code-harnesses.captureContent',                           'traces.captureContent'),
    ('code-harnesses.claudeCodeMaxConcurrentSubagents',         'harnesses.claudeCodeMaxConcurrentSubagents'),
    ('code-harnesses.claudeCodeMaxSubagentSpawnDepth',          'harnesses.claudeCodeMaxSubagentSpawnDepth'),
    ('deciding-with-a-model.maxInFlight',                       'decide.maxInFlight'),
    ('deciding-with-a-model.timeoutMs',                         'decide.timeoutMs'),
    ('decision-model-pilots.act',                               'decide.act'),
    ('dispatching-the-work.actedWindowMs',                      'dispatcher.actedWindowMs'),
    ('dispatching-the-work.acts',                               'dispatcher.acts'),
    ('dispatching-the-work.checkFetchMs',                       'dispatcher.checkFetchMs'),
    ('dispatching-the-work.fetchMs',                            'dispatcher.fetchMs'),
    ('dispatching-the-work.judgeMaxPerDay',                     'dispatcher.judgeMaxPerDay'),
    ('dispatching-the-work.judgeRetryMs',                       'dispatcher.judgeRetryMs'),
    ('dispatching-the-work.maxStartsPerHour',                   'dispatcher.maxStartsPerHour'),
    ('dispatching-the-work.sweepMs',                            'dispatcher.sweepMs'),
    ('live-updates.eventsReplayMaxAgeHours',                    'events-plumbing.eventsReplayMaxAgeHours'),
    ('live-updates.pingIntervalMs',                             'events-plumbing.pingIntervalMs'),
    ('live-updates.pingTimeoutMs',                              'events-plumbing.pingTimeoutMs'),
    ('looking-back-on-runs.reconcileMs',                        'run-retrospectives.reconcileMs'),
    ('merge-conflicts.proposeMs',                               'review-and-ship.baseConflictProposeMs'),
    ('planning-the-work.consistencyOracleLlm',                  'planning.consistencyOracleLlm'),
    ('planning-the-work.consistencyOracleModel',                'planning.consistencyOracleModel'),
    ('planning-the-work.step.maxDoesEntries',                   'planning.step.maxDoesEntries'),
    ('recording-runs.sweepIntervalMs',                          'run-record.sweepIntervalMs'),
    ('reviewing-and-shipping.submitReviewGateCaps.comments',    'review-and-ship.submitReviewGateCaps.comments'),
    ('reviewing-and-shipping.submitReviewGateCaps.description', 'review-and-ship.submitReviewGateCaps.description'),
    ('serving-bots.botHookDispatchMs',                          'bot-hooks.botHookDispatchMs'),
    ('talking-to-a-target.idleMinutes',                         'target-chat.idleMinutes'),
    ('talking-to-a-target.sweepIntervalMs',                     'target-chat.sweepIntervalMs'),
    ('the-code-map.functionalAreaRefreshIntervalMs',            'code-map.functionalAreaRefreshIntervalMs'),
    ('the-cr-test-rig.seedJudgeModel',                          'cr-test-rig.seedJudgeModel'),
    ('waiting-for-a-person.webhookReconcileIntervalMs',         'workflow.webhookReconcileIntervalMs'),
    ('watching-the-work.doneWindowMs',                          'in-flight.doneWindowMs'),
    ('watching-the-work.notPickedUpAfterMs',                    'in-flight.notPickedUpAfterMs'),
    ('watching-the-work.quietAfterMs',                          'in-flight.quietAfterMs'),
    ('watching-the-work.waitLateMs',                            'in-flight.waitLateMs'),
    ('watching-the-work.waitOverdueMs',                         'in-flight.waitOverdueMs'),
    ('who-does-each-step.defaultHarness',                       'assignments.defaultHarness'),
    ('who-does-each-step.seedSubscriptionAssignments',          'assignments.seedSubscriptionAssignments');

-- 1. Overrides.
DELETE FROM "setting_overrides" o
USING "setting_key_renames" r
WHERE o."key" = r."old_key"
  AND EXISTS (
    SELECT 1 FROM "setting_overrides" n
    WHERE n."key" = r."new_key"
      AND n."scope_level" = o."scope_level"
      AND n."scope_id" IS NOT DISTINCT FROM o."scope_id"
  );

UPDATE "setting_overrides" o
SET "key" = r."new_key"
FROM "setting_key_renames" r
WHERE o."key" = r."old_key";

-- 2. History.
UPDATE "event_log" e
SET "event_data" = e."event_data"
  || jsonb_build_object('key', r."new_key", 'renamedFrom', r."old_key")
FROM "setting_key_renames" r
WHERE e."entity_type" = 'setting'
  AND e."event_data" ->> 'key' = r."old_key";

-- 3. Frozen settings.
UPDATE "change_requests" c
SET "settings_snapshot" = (
  SELECT COALESCE(jsonb_object_agg(COALESCE(r."new_key", s."key"), s."value"), '{}'::jsonb)
  FROM jsonb_each(c."settings_snapshot") s
  LEFT JOIN "setting_key_renames" r ON r."old_key" = s."key"
  WHERE r."new_key" IS NULL OR NOT (c."settings_snapshot" ? r."new_key")
)
WHERE c."settings_snapshot" IS NOT NULL
  AND jsonb_typeof(c."settings_snapshot") = 'object'
  AND c."settings_snapshot" ?| ARRAY(SELECT "old_key" FROM "setting_key_renames");

DROP TABLE "setting_key_renames";
