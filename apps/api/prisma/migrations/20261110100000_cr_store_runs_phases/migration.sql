-- _plans/one-cr-store.md, Phase 6.1 and 6.2: the run history and the implementation phases move
-- into the CR store's document. Ids are kept, times are ISO strings (UTC, milliseconds) — the
-- shapes `crViewRunSchema` and `crViewPhaseSchema` (@rogo/api-schemas `cr-view.ts`) read:
--
--   cr.doc.runs          every `cr_runs` row of the change request, by number, each with its
--                        `run_steps` (step index, key, id) and each step with its `step_rounds`
--                        (by number);
--   cr.doc.currentRunId  `change_requests.current_run_id`;
--   cr.doc.phases        every `implementation_phases` row, superseded generations included, in
--                        the order made, each with its `phase_changes` row as `changes`. A phase's
--                        diff becomes a document of the store: its bytes in `shared.blobs` (scope
--                        `change-requests`, `identity` encoding, digest the SHA-256 of its UTF-8
--                        bytes — what `ICrDocuments.put` digests), referenced by the change request
--                        under the role `phase-diff:<phase id>`; the phase keeps only the digest.
--
-- The tables, `change_requests.current_run_id` and the foreign keys into them are dropped by the
-- next migration, once nothing reads them. The GIN indexes serve `ICrIndex.runOwner` and
-- `ICrIndex.phaseOwner` (a run, step or round, and a phase, by id).

CREATE INDEX "cr_doc_runs_idx" ON "change_requests"."cr" USING GIN (("doc"->'runs') jsonb_path_ops);
CREATE INDEX "cr_doc_phases_idx" ON "change_requests"."cr" USING GIN (("doc"->'phases') jsonb_path_ops);

-- A phase's diff, as a document of the store.
INSERT INTO "shared"."blobs" ("scope", "digest", "kind", "encoding", "body_json", "body_blob", "bytes", "created_at")
SELECT DISTINCT ON (encode(sha256(convert_to(c."diff", 'UTF8')), 'hex'))
       'change-requests',
       encode(sha256(convert_to(c."diff", 'UTF8')), 'hex'),
       'phase-diff',
       'identity',
       NULL,
       convert_to(c."diff", 'UTF8'),
       octet_length(convert_to(c."diff", 'UTF8')),
       c."created_at"
  FROM "change_requests"."phase_changes" c
ON CONFLICT ("scope", "digest") DO NOTHING;

INSERT INTO "shared"."blob_refs" ("scope", "owner_kind", "owner_id", "role", "digest")
SELECT 'change-requests', 'cr', p."change_request_id"::text, 'phase-diff:' || p."id"::text,
       encode(sha256(convert_to(c."diff", 'UTF8')), 'hex')
  FROM "change_requests"."phase_changes" c
  JOIN "change_requests"."implementation_phases" p ON p."id" = c."phase_id"
ON CONFLICT DO NOTHING;

-- The runs, each with its steps and their rounds.
UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{runs}', r."runs", true)
  FROM (
    SELECT run."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', run."id"::text,
               'number', run."number",
               'reason', run."reason",
               'redoRequestId', run."redo_request_id"::text,
               'startedAt', to_char(run."started_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'startedBy', run."started_by",
               'endedAt', to_char(run."ended_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'endReason', run."end_reason",
               'source', run."source",
               'steps', COALESCE((
                 SELECT jsonb_agg(
                          jsonb_build_object(
                            'id', s."id"::text,
                            'parentRoundId', s."parent_round_id"::text,
                            'stepKey', s."step_key",
                            'phaseNumber', s."phase_number",
                            'stepIndex', s."step_index",
                            'kind', s."kind",
                            'rounds', COALESCE((
                              SELECT jsonb_agg(
                                       jsonb_build_object(
                                         'id', o."id"::text,
                                         'number', o."number",
                                         'openedBy', o."opened_by",
                                         'redoRequestId', o."redo_request_id"::text,
                                         'gateCycle', o."gate_cycle",
                                         'phaseId', o."phase_id"::text,
                                         'openedAt', to_char(o."opened_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                         'source', o."source"
                                       )
                                       ORDER BY o."number"
                                     )
                                FROM "change_requests"."step_rounds" o
                               WHERE o."run_step_id" = s."id"
                            ), '[]'::jsonb)
                          )
                          ORDER BY s."step_index", s."step_key", s."id"
                        )
                   FROM "change_requests"."run_steps" s
                  WHERE s."run_id" = run."id"
               ), '[]'::jsonb)
             )
             ORDER BY run."number"
           ) AS "runs"
      FROM "change_requests"."cr_runs" run
     GROUP BY run."change_request_id"
  ) r
 WHERE d."cr_id" = r."change_request_id";

-- The current run.
UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{currentRunId}', to_jsonb(c."current_run_id"::text), true)
  FROM "change_requests"."change_requests" c
 WHERE d."cr_id" = c."id" AND c."current_run_id" IS NOT NULL;

-- The phases, each with what its commit changed.
UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{phases}', ph."phases", true)
  FROM (
    SELECT p."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', p."id"::text,
               'phaseNumber', p."phase_number",
               'phaseName', p."phase_name",
               'description', p."description",
               'status', p."status",
               'commitSha', p."commit_sha",
               'commitMessage', p."commit_message",
               'startedAt', to_char(p."started_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'completedAt', to_char(p."completed_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'generation', p."generation",
               'supersededAt', to_char(p."superseded_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'runId', p."run_id"::text,
               'createdAt', to_char(p."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'updatedAt', to_char(p."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'changes', (
                 SELECT jsonb_build_object(
                          'parentSha', c."parent_sha",
                          'sha', c."sha",
                          'files', c."files",
                          'diffDigest', encode(sha256(convert_to(c."diff", 'UTF8')), 'hex'),
                          'truncated', c."truncated",
                          'createdAt', to_char(c."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                        )
                   FROM "change_requests"."phase_changes" c
                  WHERE c."phase_id" = p."id"
               )
             )
             ORDER BY p."created_at", p."phase_number", p."generation", p."id"
           ) AS "phases"
      FROM "change_requests"."implementation_phases" p
     GROUP BY p."change_request_id"
  ) ph
 WHERE d."cr_id" = ph."change_request_id";
