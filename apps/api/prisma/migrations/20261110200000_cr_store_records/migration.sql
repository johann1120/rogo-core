-- _plans/one-cr-store.md, Phase 6.3: the redos, step-ins, step comments and legacy review threads
-- move into the CR store's document. Every row of `redo_requests`, `step_ins`, `step_comments` and
-- `review_threads` is copied into its change request's `cr.doc` — `redos` by number, `stepIns` and
-- `comments` oldest first, `reviewThreads` by step, creation and thread id — each row whole, its
-- id unchanged (the run history's rounds and a merge conflict name a redo by it), the change
-- request's id left out, times as ISO strings (UTC, milliseconds): the shapes `crViewSchema`
-- (@rogo/api-schemas `cr-view.ts`) reads. The tables are dropped by 20261110202000, once nothing
-- reads them.
--
-- The GIN indexes back `ICrIndex.holding` — a redo found by its id or execution id, a step-in by
-- its id or its person — by jsonb containment.

CREATE INDEX "cr_doc_redos_idx" ON "change_requests"."cr" USING GIN (("doc"->'redos') jsonb_path_ops);
CREATE INDEX "cr_doc_step_ins_idx" ON "change_requests"."cr" USING GIN (("doc"->'stepIns') jsonb_path_ops);

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{redos}', r."redos", true)
  FROM (
    SELECT q."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', q."id"::text,
               'number', q."number",
               'stepIndex', q."step_index",
               'phaseId', q."phase_id"::text,
               'stepKey', q."step_key",
               'label', q."label",
               'instructions', q."instructions",
               'updateBase', q."update_base",
               'replaces', q."replaces",
               'requestedBy', q."requested_by",
               'requestedAt', to_char(q."requested_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'headBefore', q."head_before",
               'resetTo', q."reset_to",
               'baseAfter', q."base_after",
               'conflict', CASE WHEN jsonb_typeof(q."conflict") = 'array' THEN q."conflict" END,
               'phasesSupersededAt', to_char(q."phases_superseded_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'appliedAt', to_char(q."applied_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'outcome', q."outcome",
               'reason', q."reason",
               'executionId', q."execution_id"
             )
             ORDER BY q."number"
           ) AS "redos"
      FROM "change_requests"."redo_requests" q
     GROUP BY q."change_request_id"
  ) r
 WHERE d."cr_id" = r."change_request_id";

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{stepIns}', s."step_ins", true)
  FROM (
    SELECT i."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', i."id"::text,
               'activityRecordId', i."activity_record_id"::text,
               'stepKey', i."step_key",
               'phaseId', i."phase_id"::text,
               'mode', i."mode",
               'requestedBy', i."requested_by",
               'conversationId', i."conversation_id"::text,
               'outcome', i."outcome",
               'anchor', CASE WHEN jsonb_typeof(i."anchor") = 'object' THEN i."anchor" END,
               'requestedAt', to_char(i."requested_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'stoppedAt', to_char(i."stopped_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'endedAt', to_char(i."ended_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'stopWaitMs', i."stop_wait_ms",
               'carryOnMessage', i."carry_on_message",
               'carriedOnBy', i."carried_on_by",
               'carriedOnAt', to_char(i."carried_on_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'carryOnRecordId', i."carry_on_record_id"::text,
               'carryOnResumed', i."carry_on_resumed"
             )
             ORDER BY i."requested_at", i."id"
           ) AS "step_ins"
      FROM "change_requests"."step_ins" i
     GROUP BY i."change_request_id"
  ) s
 WHERE d."cr_id" = s."change_request_id";

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{comments}', c."comments", true)
  FROM (
    SELECT m."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', m."id"::text,
               'activityRecordId', m."activity_record_id"::text,
               'authorType', m."author_type",
               'authorId', m."author_id",
               'commentText', m."comment_text",
               'isResolved', m."is_resolved",
               'createdAt', to_char(m."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY m."created_at", m."id"
           ) AS "comments"
      FROM "change_requests"."step_comments" m
     GROUP BY m."change_request_id"
  ) c
 WHERE d."cr_id" = c."change_request_id";

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{reviewThreads}', t."threads", true)
  FROM (
    SELECT h."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', h."id"::text,
               'stepId', h."step_id",
               'threadId', h."thread_id",
               'obligationId', h."obligation_id",
               'anchor', h."anchor",
               'openedBy', h."opened_by",
               'reviewers', h."reviewers",
               'openedCycle', h."opened_cycle",
               'state', h."state",
               'disagreeRounds', h."disagree_rounds",
               'blocking', h."blocking",
               'outOfScope', h."out_of_scope",
               'escalatedCycle', h."escalated_cycle",
               'messages', h."messages",
               'createdAt', to_char(h."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'updatedAt', to_char(h."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY h."step_id", h."created_at", h."thread_id"
           ) AS "threads"
      FROM "change_requests"."review_threads" h
     GROUP BY h."change_request_id"
  ) t
 WHERE d."cr_id" = t."change_request_id";
