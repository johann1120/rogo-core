-- _plans/one-cr-store.md, Phase 6.4: the merge conflicts, the decision actions and the functional
-- area list move into the CR store's document, each row whole, its id unchanged, the change
-- request's id left out, times as ISO strings (UTC, milliseconds) — the shapes `crViewSchema`
-- (@rogo/api-schemas `cr-view.ts`) reads:
--
--   - every `base_conflicts` row into `doc.baseConflicts`, oldest first, with its
--     `base_conflict_items` in order as `items` (each side's text under `left`, `right`, `base`;
--     the proposal and the decision as objects, or null);
--   - the action of every `model_decisions` row that recorded one into `doc.decisionActions`,
--     oldest first — the action is the change request's fact; the decision itself stays in the
--     decision log, which spans change requests and outlives them;
--   - every `functional_area_list_revisions` row into `doc.areaListRevisions`, by revision.
--
-- The tables (and the action columns) are dropped by 20261110202000, once nothing reads them.
-- The GIN indexes back `ICrIndex.holding`: a merge conflict found by its id, a conflict's id, its
-- proposal holder or the open ones; an action by its decision.

CREATE INDEX "cr_doc_base_conflicts_idx" ON "change_requests"."cr" USING GIN (("doc"->'baseConflicts') jsonb_path_ops);
CREATE INDEX "cr_doc_decision_actions_idx" ON "change_requests"."cr" USING GIN (("doc"->'decisionActions') jsonb_path_ops);

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{baseConflicts}', b."conflicts", true)
  FROM (
    SELECT c."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', c."id"::text,
               'recordIds', to_jsonb(c."record_ids"),
               'source', c."source",
               'redoRequestId', c."redo_request_id"::text,
               'activityType', c."activity_type",
               'targetBranch', c."target_branch",
               'targetSha', c."target_sha",
               'oursSha', c."ours_sha",
               'commits', COALESCE(
                 (SELECT jsonb_agg(jsonb_build_object('sha', e->>'sha', 'subject', e->>'subject') ORDER BY o)
                    FROM jsonb_array_elements(
                           CASE WHEN jsonb_typeof(c."commits") = 'array' THEN c."commits" ELSE '[]'::jsonb END
                         ) WITH ORDINALITY AS x(e, o)
                   WHERE jsonb_typeof(e->'sha') = 'string' AND jsonb_typeof(e->'subject') = 'string'),
                 '[]'::jsonb),
               'commitsTotal', c."commits_total",
               'files', to_jsonb(c."files"),
               'status', c."status",
               'proposalState', c."proposal_state",
               'proposalError', c."proposal_error",
               'leaseHolder', c."lease_holder",
               'leaseExpiresAt', to_char(c."lease_expires_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'proposedBy', c."proposed_by",
               'resolvedBy', c."resolved_by",
               'resolvedAt', to_char(c."resolved_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'mergeSha', c."merge_sha",
               'createdAt', to_char(c."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'updatedAt', to_char(c."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'items', COALESCE(
                 (SELECT jsonb_agg(
                           jsonb_build_object(
                             'id', i."id"::text,
                             'path', i."path",
                             'ordinal', i."ordinal",
                             'kind', i."kind",
                             'why', i."why",
                             'leftPath', i."left_path",
                             'rightPath', i."right_path",
                             'left', i."left_text",
                             'right', i."right_text",
                             'base', i."base_text",
                             'contextBefore', i."context_before",
                             'contextAfter', i."context_after",
                             'startLine', i."start_line",
                             'proposal', CASE WHEN i."proposal_choice" IS NULL THEN NULL ELSE
                               jsonb_build_object(
                                 'choice', i."proposal_choice",
                                 'text', i."proposal_text",
                                 'why', COALESCE(
                                   (SELECT jsonb_agg(w ORDER BY o)
                                      FROM jsonb_array_elements(
                                             CASE WHEN jsonb_typeof(i."proposal_why") = 'array' THEN i."proposal_why" ELSE '[]'::jsonb END
                                           ) WITH ORDINALITY AS y(w, o)
                                     WHERE jsonb_typeof(w) = 'string'),
                                   '[]'::jsonb)
                               ) END,
                             'decision', CASE WHEN i."decision" IS NULL OR i."decided_at" IS NULL THEN NULL ELSE
                               jsonb_build_object(
                                 'outcome', i."decision",
                                 'text', i."decision_text",
                                 'by', COALESCE(i."decided_by", ''),
                                 'at', to_char(i."decided_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                               ) END,
                             'createdAt', to_char(i."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                             'updatedAt', to_char(i."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                           )
                           ORDER BY i."ordinal")
                    FROM "change_requests"."base_conflict_items" i
                   WHERE i."base_conflict_id" = c."id"),
                 '[]'::jsonb)
             )
             ORDER BY c."created_at", c."id"
           ) AS "conflicts"
      FROM "change_requests"."base_conflicts" c
     GROUP BY c."change_request_id"
  ) b
 WHERE d."cr_id" = b."change_request_id";

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{decisionActions}', a."actions", true)
  FROM (
    SELECT m."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'decisionId', m."id"::text,
               'purpose', m."purpose",
               'kind', m."action"->>'kind',
               'parkEventId', m."action"->>'parkEventId',
               'level', m."action"->>'level',
               'phaseId', m."action"->>'phaseId',
               'stepIndex', (m."action"->>'stepIndex')::int,
               'by', m."action"->>'by',
               'actionKey', m."action_key",
               'recordedAt', to_char(m."acted_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'outcome', m."action_outcome",
               'detail', m."action_detail",
               'settledAt', to_char(m."action_settled_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY m."acted_at", m."id"
           ) AS "actions"
      FROM "change_requests"."model_decisions" m
     WHERE m."change_request_id" IS NOT NULL
       AND m."action_key" IS NOT NULL
       AND m."acted_at" IS NOT NULL
       AND jsonb_typeof(m."action") = 'object'
     GROUP BY m."change_request_id"
  ) a
 WHERE d."cr_id" = a."change_request_id";

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{areaListRevisions}', f."revisions", true)
  FROM (
    SELECT r."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', r."id"::text,
               'revision', r."revision",
               'revisedBy', r."revised_by",
               'actor', r."actor",
               'activityRecordId', r."activity_record_id"::text,
               'entries', CASE WHEN jsonb_typeof(r."entries") = 'array' THEN r."entries" ELSE '[]'::jsonb END,
               'dropped', CASE WHEN jsonb_typeof(r."dropped") = 'array' THEN r."dropped" ELSE '[]'::jsonb END,
               'changes', CASE WHEN jsonb_typeof(r."changes") = 'object' THEN r."changes"
                               ELSE '{"added":[],"dropped":[],"changed":[]}'::jsonb END,
               'createdAt', to_char(r."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY r."revision"
           ) AS "revisions"
      FROM "change_requests"."functional_area_list_revisions" r
     GROUP BY r."change_request_id"
  ) f
 WHERE d."cr_id" = f."change_request_id";
