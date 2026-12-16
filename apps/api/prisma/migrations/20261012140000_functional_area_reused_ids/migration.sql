-- Rogo's own code map switches to the domain list (_plans/domain-refactor/00-tooling.md, 0.7.8).
-- Every retired id stays under one successor's `formerly`, so a stored old id still resolves:
-- work-item areas, capability members, a change request's classification and a retrospective's
-- draft all resolve through `formerly` on read, and a dispatch permission's ids are read as they
-- are now as well (`permitted` in core/dispatch/hold.ts). None of them is rewritten for a rename.
--
-- Three ids are reused with a new meaning, and an old row naming one would be read as the new
-- area. They are translated to the area most of their old files went to (the plurality successor
-- in _plans/domain-refactor/data/id-translation.tsv):
--   change-requests  the CR record and its page            -> cr-page   (now: the whole CR domain)
--   observability    logs, traces, metrics (cross-cutting) -> telemetry (now: telemetry + audit)
--   frozen-surfaces  the frozen features, org tree included -> org-tree (now: without the org tree)
-- Three more keep their string: `attachments` and `interactive-tickets` (the plurality is the
-- same id) and `shared` (old and new are the same cross-cutting, report-only area; its plurality
-- successor by file count, change-request-records, would make a report-only id hold).
--
-- Only rows of Rogo's own repository (its repo_url ends in /rogo-mvp, production alone governs
-- it): every other repository has a code map of its own, where these strings mean what they meant.
--
-- Stores: work_items.functional_areas, capabilities.members, change_requests.metadata (areas,
-- areasFromAnalyst, requestedAreas), the request_intake activity record's output_data (areas,
-- submitted.areas, payload.areas), dispatch.permissions (declared_at_grant,
-- earlier_declared_at_grant, met_at_grant) and run_retrospectives.proposals (draft.functionalArea).
-- Not cr_intake.proposals: an intake's proposal versions are its record; an open one is checked at
-- approve against the ids the map knows.
--
-- Idempotent: no translated-to id is translated again, so a second run finds nothing left. Run
-- after the new list is what Rogo reads: a row written with a reused id in its NEW meaning before
-- this runs would be translated too.

CREATE TEMP TABLE "fa_reused" ("old_id" text PRIMARY KEY, "new_id" text NOT NULL);
INSERT INTO "fa_reused" ("old_id", "new_id") VALUES
  ('change-requests', 'cr-page'),
  ('frozen-surfaces', 'org-tree'),
  ('observability', 'telemetry');

CREATE TEMP TABLE "fa_repos" ("id" uuid PRIMARY KEY);
INSERT INTO "fa_repos" ("id")
SELECT "id" FROM "repositories" WHERE "repo_url" ~ '[/:]rogo-mvp(\.git)?/?$';

-- A text[] with each reused id translated, each id once, first occurrence's order kept.
CREATE FUNCTION pg_temp.fa_ids(ids text[]) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(id ORDER BY first), '{}')
  FROM (
    SELECT COALESCE(r."new_id", u.id) AS id, min(u.ord) AS first
    FROM unnest(ids) WITH ORDINALITY AS u(id, ord)
    LEFT JOIN "fa_reused" r ON r."old_id" = u.id
    GROUP BY 1
  ) t
$$;

-- A JSON array of strings, or of objects with an `area` key, with each reused id translated.
-- Anything else is returned as it is.
CREATE FUNCTION pg_temp.fa_json(value jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN value IS NULL OR jsonb_typeof(value) <> 'array' THEN value
    ELSE (
      SELECT COALESCE(jsonb_agg(
        CASE
          WHEN jsonb_typeof(e) = 'string' AND r."new_id" IS NOT NULL THEN to_jsonb(r."new_id")
          WHEN jsonb_typeof(e) = 'object' AND r."new_id" IS NOT NULL
            THEN jsonb_set(e, '{area}', to_jsonb(r."new_id"))
          ELSE e
        END ORDER BY ord), '[]'::jsonb)
      FROM jsonb_array_elements(value) WITH ORDINALITY AS a(e, ord)
      LEFT JOIN "fa_reused" r ON r."old_id" = CASE jsonb_typeof(e)
        WHEN 'string' THEN e #>> '{}'
        WHEN 'object' THEN e ->> 'area'
      END
    )
  END
$$;

-- Whether a JSON array names a reused id, as a string or as an object's `area`.
CREATE FUNCTION pg_temp.fa_json_has(value jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT jsonb_typeof(value) = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(value) e
    JOIN "fa_reused" r ON r."old_id" = CASE jsonb_typeof(e)
      WHEN 'string' THEN e #>> '{}'
      WHEN 'object' THEN e ->> 'area'
    END
  )
$$;

-- ── work_items.functional_areas ──────────────────────────────────────────────
-- A work item that already names the new id keeps one row, at the old one's position.
DELETE FROM "work_items"."functional_areas" t
USING "work_items"."functional_areas" o, "fa_reused" r
WHERE o."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND o."functional_area_id" = r."old_id"
  AND t."work_item_id" = o."work_item_id"
  AND t."repository_id" = o."repository_id"
  AND t."functional_area_id" = r."new_id";

UPDATE "work_items"."functional_areas" f
SET "functional_area_id" = r."new_id"
FROM "fa_reused" r
WHERE f."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND f."functional_area_id" = r."old_id";

-- ── capabilities.members ─────────────────────────────────────────────────────
-- A functional area belongs to one capability at most: when the new id is already a member of
-- one, the old id's membership goes.
DELETE FROM "capabilities"."members" o
USING "fa_reused" r
WHERE o."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND o."functional_area_id" = r."old_id"
  AND EXISTS (
    SELECT 1 FROM "capabilities"."members" t
    WHERE t."repository_id" = o."repository_id" AND t."functional_area_id" = r."new_id"
  );

UPDATE "capabilities"."members" m
SET "functional_area_id" = r."new_id"
FROM "fa_reused" r
WHERE m."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND m."functional_area_id" = r."old_id";

-- ── change_requests.metadata ─────────────────────────────────────────────────
UPDATE "change_requests" c
SET "metadata" = c."metadata"
  || CASE WHEN c."metadata" ? 'areas'
       THEN jsonb_build_object('areas', pg_temp.fa_json(c."metadata" -> 'areas')) ELSE '{}' END
  || CASE WHEN c."metadata" ? 'areasFromAnalyst'
       THEN jsonb_build_object('areasFromAnalyst', pg_temp.fa_json(c."metadata" -> 'areasFromAnalyst'))
       ELSE '{}' END
  || CASE WHEN c."metadata" ? 'requestedAreas'
       THEN jsonb_build_object('requestedAreas', pg_temp.fa_json(c."metadata" -> 'requestedAreas'))
       ELSE '{}' END
WHERE c."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND jsonb_typeof(c."metadata") = 'object'
  AND (pg_temp.fa_json_has(c."metadata" -> 'areas')
    OR pg_temp.fa_json_has(c."metadata" -> 'areasFromAnalyst')
    OR pg_temp.fa_json_has(c."metadata" -> 'requestedAreas'));

-- ── the intake assessment: the request_intake record's output_data ───────────
UPDATE "activity_records" a
SET "output_data" = a."output_data"
  || CASE WHEN a."output_data" ? 'areas'
       THEN jsonb_build_object('areas', pg_temp.fa_json(a."output_data" -> 'areas')) ELSE '{}' END
  || CASE WHEN jsonb_typeof(a."output_data" -> 'submitted') = 'object' AND a."output_data" -> 'submitted' ? 'areas'
       THEN jsonb_build_object('submitted', jsonb_set(a."output_data" -> 'submitted', '{areas}',
              pg_temp.fa_json(a."output_data" #> '{submitted,areas}')))
       ELSE '{}' END
  || CASE WHEN jsonb_typeof(a."output_data" -> 'payload') = 'object' AND a."output_data" -> 'payload' ? 'areas'
       THEN jsonb_build_object('payload', jsonb_set(a."output_data" -> 'payload', '{areas}',
              pg_temp.fa_json(a."output_data" #> '{payload,areas}')))
       ELSE '{}' END
FROM "change_requests" c
WHERE a."change_request_id" = c."id"
  AND c."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND a."activity_type" = 'request_intake'
  AND jsonb_typeof(a."output_data") = 'object'
  AND (pg_temp.fa_json_has(a."output_data" -> 'areas')
    OR pg_temp.fa_json_has(a."output_data" #> '{submitted,areas}')
    OR pg_temp.fa_json_has(a."output_data" #> '{payload,areas}'));

-- ── dispatch.permissions ─────────────────────────────────────────────────────
-- declared_at_grant and met_at_grant are the later change request's ids (its repository is the
-- row's); earlier_declared_at_grant the earlier one's, in its own repository. Order does not
-- matter: `permitted` reads every one through `declaredKeyOf`, which sorts.
UPDATE "dispatch"."permissions" p
SET "declared_at_grant" = pg_temp.fa_ids(p."declared_at_grant"),
    "met_at_grant" = pg_temp.fa_ids(p."met_at_grant")
WHERE p."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND (p."declared_at_grant" && (SELECT array_agg("old_id") FROM "fa_reused")
    OR p."met_at_grant" && (SELECT array_agg("old_id") FROM "fa_reused"));

UPDATE "dispatch"."permissions" p
SET "earlier_declared_at_grant" = pg_temp.fa_ids(p."earlier_declared_at_grant")
FROM "change_requests" e
WHERE e."id" = p."earlier_change_request_id"
  AND e."repository_id" IN (SELECT "id" FROM "fa_repos")
  AND p."earlier_declared_at_grant" && (SELECT array_agg("old_id") FROM "fa_reused");

-- ── run_retrospectives.proposals: draft.functionalArea ───────────────────────
-- Filed into the retrospective's repository, else its change request's.
UPDATE "run_retrospectives"."proposals" pr
SET "draft" = jsonb_set(pr."draft", '{functionalArea}', to_jsonb(r."new_id"))
FROM "run_retrospectives"."retrospectives" rt
LEFT JOIN "change_requests" c ON c."id" = rt."change_request_id",
     "fa_reused" r
WHERE rt."id" = pr."retrospective_id"
  AND COALESCE(rt."repository_id", c."repository_id") IN (SELECT "id" FROM "fa_repos")
  AND pr."draft" ->> 'functionalArea' = r."old_id";

DROP FUNCTION pg_temp.fa_json_has(jsonb);
DROP FUNCTION pg_temp.fa_json(jsonb);
DROP FUNCTION pg_temp.fa_ids(text[]);
DROP TABLE "fa_repos";
DROP TABLE "fa_reused";
