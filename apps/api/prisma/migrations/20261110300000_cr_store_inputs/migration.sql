-- _plans/one-cr-store.md, Phase 6.5: the control inputs move into the CR store's document.
-- Every `cr_control_inputs` row is copied into its change request's `cr.doc.inputs`, oldest first,
-- times as ISO strings (UTC, milliseconds) — the shape `crViewInputSchema` (@rogo/api-schemas)
-- reads; its source (kind, id) is the dedup key the `inputCreated` rule keeps. The open ones
-- (pending or accepted) are mirrored in the index column `cr.pending_inputs`, which the cross-CR
-- sweep reads (`index.pendingInputs`). The table itself is dropped by
-- 20261110303000_drop_cr_inputs_evidence_preview_leases, once nothing reads it.

ALTER TABLE "change_requests"."cr" ADD COLUMN "pending_inputs" JSONB NOT NULL DEFAULT '[]';

-- The sweep reads only the change requests with an open input.
CREATE INDEX "cr_pending_inputs_idx" ON "change_requests"."cr" ("cr_id")
  WHERE "pending_inputs" <> '[]'::jsonb;

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{inputs}', i."inputs", true)
  FROM (
    SELECT c."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', c."id",
               'source', jsonb_build_object('kind', c."source_kind", 'id', c."source_id"),
               'input', c."envelope",
               'data', c."data",
               'disposition', c."disposition",
               'receipt', c."receipt",
               'createdAt', to_char(c."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'updatedAt', to_char(c."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY c."created_at", c."id"
           ) AS "inputs"
      FROM "change_requests"."cr_control_inputs" c
     GROUP BY c."change_request_id"
  ) i
 WHERE d."cr_id" = i."change_request_id";

UPDATE "change_requests"."cr" d
   SET "pending_inputs" = p."pending"
  FROM (
    SELECT c."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', c."id",
               'at', to_char(c."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY c."created_at", c."id"
           ) AS "pending"
      FROM "change_requests"."cr_control_inputs" c
     WHERE c."disposition" IN ('pending', 'accepted')
     GROUP BY c."change_request_id"
  ) p
 WHERE d."cr_id" = p."change_request_id";
