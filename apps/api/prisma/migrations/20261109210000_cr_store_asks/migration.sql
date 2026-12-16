-- _plans/one-cr-store.md, Phase 4.1: the asks of the person move into the CR store's document.
-- Every `person_asks` row is copied into its change request's `cr.doc.asks`, oldest first, times
-- as ISO strings (UTC, milliseconds) — the shape `crViewAskSchema` (@rogo/api-schemas) reads.
-- The table itself is dropped by the next migration, once nothing reads it.

CREATE INDEX "cr_doc_asks_idx" ON "change_requests"."cr" USING GIN (("doc"->'asks') jsonb_path_ops);

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{asks}', a."asks", true)
  FROM (
    SELECT p."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', p."id"::text,
               'phaseId', p."phase_id"::text,
               'activityType', p."activity_type",
               'stepKey', p."step_key",
               'activityRecordId', p."activity_record_id"::text,
               'state', p."state",
               'ticketId', p."ticket_id"::text,
               'sessionId', p."session_id",
               'sessionKey', p."session_key",
               'items', p."items",
               'judge', p."judge",
               'answers', p."answers",
               'claimedAt', to_char(p."claimed_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'answeredBy', p."answered_by",
               'answeredAt', to_char(p."answered_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'deliveredAt', to_char(p."delivered_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'createdAt', to_char(p."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY p."created_at", p."id"
           ) AS "asks"
      FROM "change_requests"."person_asks" p
     GROUP BY p."change_request_id"
  ) a
 WHERE d."cr_id" = a."change_request_id";
