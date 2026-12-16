-- A "fixed" decision on a retrospective finding (_plans/retro-findings-tool.md, 2.2): a person says
-- the finding was fixed and where (`fixed_in`: a commit SHA or a CR ref). Allowed once per finding
-- (`decisions_one_fixed`), after an accept too. The `decision` column already fits `fixed`.
--
-- The views carry it: `v_fingerprints` the scope's latest `fixed` decision (`fixed_in`, `fixed_at`),
-- `v_run_retrospective_findings` the finding's `accepted` and `accepted_at` (a filing's grace runs
-- from the accept, not from a later `fixed`), its latest decision's `fixed_in`, and the scope's
-- `scope_fixed_in` / `scope_fixed_at`. `CREATE OR REPLACE VIEW` adds columns only at the
-- end, so every existing column keeps its place.

ALTER TABLE "run_insights"."decisions" ADD COLUMN "fixed_in" VARCHAR(80);

CREATE UNIQUE INDEX "decisions_one_fixed" ON "run_insights"."decisions" ("finding_id")
  WHERE "decision" = 'fixed';

CREATE OR REPLACE VIEW "run_insights"."v_fingerprints" AS
SELECT s.customer_id,
    s.repository_id,
    s.fingerprint,
    count(DISTINCT s.change_request_id)::integer AS cr_count,
    min(s.created_at) AS first_seen,
    max(s.created_at) AS last_seen,
    latest.decision AS latest_decision,
    latest.created_at AS latest_decision_at,
    accepted.work_item_id AS accepted_work_item_id,
    accepted.work_item_ref AS accepted_work_item_ref,
    fixed.fixed_in,
    fixed.created_at AS fixed_at
   FROM run_insights.v_finding_scopes s
     LEFT JOIN LATERAL ( SELECT d.decision,
            d.created_at
           FROM run_insights.decisions d
          WHERE NOT d.customer_id IS DISTINCT FROM s.customer_id AND NOT d.repository_id IS DISTINCT FROM s.repository_id AND d.fingerprint = s.fingerprint
          ORDER BY d.created_at DESC, d.id DESC
         LIMIT 1) latest ON true
     LEFT JOIN LATERAL ( SELECT l.work_item_id,
            l.work_item_ref
           FROM run_insights.decisions d
             JOIN run_insights.decision_work_items l ON l.decision_id = d.id
          WHERE NOT d.customer_id IS DISTINCT FROM s.customer_id AND NOT d.repository_id IS DISTINCT FROM s.repository_id AND d.fingerprint = s.fingerprint AND d.decision::text = 'accepted'::text
          ORDER BY d.created_at, d.id
         LIMIT 1) accepted ON true
     LEFT JOIN LATERAL ( SELECT d.fixed_in,
            d.created_at
           FROM run_insights.decisions d
          WHERE NOT d.customer_id IS DISTINCT FROM s.customer_id AND NOT d.repository_id IS DISTINCT FROM s.repository_id AND d.fingerprint = s.fingerprint AND d.decision::text = 'fixed'::text
          ORDER BY d.created_at DESC, d.id DESC
         LIMIT 1) fixed ON true
  GROUP BY s.customer_id, s.repository_id, s.fingerprint, latest.decision, latest.created_at, accepted.work_item_id, accepted.work_item_ref, fixed.fixed_in, fixed.created_at;

CREATE OR REPLACE VIEW "run_insights"."v_run_retrospective_findings" AS
SELECT f.id AS finding_id,
    s.retrospective_id,
    s.customer_id,
    s.repository_id,
    f.fingerprint,
    f.category,
    f.target,
    f.severity,
    f.step,
    f.key,
    f.title,
    f.suggestion,
    f.evidence,
    f.created_at,
    own.decision,
    own.created_at AS decided_at,
    own.decided_by,
    own.note AS decision_note,
    acc.id AS accepted_decision_id,
    link.work_item_id,
    link.work_item_ref,
    link.filed AS work_item_filed,
    ( SELECT count(*)::integer AS count
           FROM run_insights.proposals p
          WHERE p.finding_id = f.id) AS proposals,
    COALESCE(h.cr_count, 0) AS seen_in_crs,
    h.latest_decision AS scope_decision,
    h.latest_decision_at AS scope_decision_at,
    h.accepted_work_item_id AS scope_work_item_id,
    h.accepted_work_item_ref AS scope_work_item_ref,
    acc.filing_error,
    acc.id IS NOT NULL AS accepted,
    own.fixed_in,
    h.fixed_in AS scope_fixed_in,
    h.fixed_at AS scope_fixed_at,
    acc.created_at AS accepted_at
   FROM run_insights.v_finding_scopes s
     JOIN run_insights.findings f ON f.id = s.finding_id
     LEFT JOIN LATERAL ( SELECT d.decision,
            d.created_at,
            d.decided_by,
            d.note,
            d.fixed_in
           FROM run_insights.decisions d
          WHERE d.finding_id = f.id
          ORDER BY d.created_at DESC, d.id DESC
         LIMIT 1) own ON true
     LEFT JOIN run_insights.decisions acc ON acc.finding_id = f.id AND acc.decision::text = 'accepted'::text
     LEFT JOIN run_insights.decision_work_items link ON link.decision_id = acc.id
     LEFT JOIN run_insights.v_fingerprints h ON NOT h.customer_id IS DISTINCT FROM s.customer_id AND NOT h.repository_id IS DISTINCT FROM s.repository_id AND h.fingerprint = s.fingerprint;
