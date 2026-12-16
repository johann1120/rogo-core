-- Read-only views of sealed, audited runs. No live CR fact table is a second source.
CREATE VIEW run_insights.v_submission_refusals AS
WITH refused AS (
  SELECT a.customer_id, a.record_id, a.change_request_id,
         rp.role AS attempt_key, p.body_json->'record'->>'activityType' AS activity_type,
         r.value AS rejection, r.n AS refusal_number
  FROM run_insights.v_record_audits a
  JOIN run_insights.record_parts rp ON rp.record_id = a.record_id AND rp.role LIKE 'attempts/%'
  JOIN run_insights.parts p ON p.digest = rp.digest AND p.encoding = 'json'
  CROSS JOIN LATERAL jsonb_array_elements(CASE
    WHEN jsonb_typeof(p.body_json->'record'->'submitRejections') = 'array'
    THEN p.body_json->'record'->'submitRejections' ELSE '[]'::jsonb END)
    WITH ORDINALITY r(value, n)
), named AS (
  SELECT r.*, c.value->>'checkId' AS check_id, code.value AS code
  FROM refused r
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.rejection->'checks', '[]'::jsonb)) c(value)
  CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(c.value->'codes', '[]'::jsonb)) code(value)
)
SELECT customer_id, record_id, change_request_id, attempt_key, activity_type, refusal_number, check_id, code FROM named
UNION ALL
SELECT r.customer_id, r.record_id, r.change_request_id, r.attempt_key, r.activity_type,
       r.refusal_number, 'unattributed' AS check_id, code.value AS code
FROM refused r
CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.rejection->'codes', '[]'::jsonb)) code(value)
WHERE NOT EXISTS (SELECT 1 FROM named n WHERE n.record_id = r.record_id AND n.attempt_key = r.attempt_key
  AND n.refusal_number = r.refusal_number AND n.code = code.value)
UNION ALL
SELECT r.customer_id, r.record_id, r.change_request_id, r.attempt_key, r.activity_type,
       r.refusal_number, 'schema' AS check_id, issue.value->>'code' AS code
FROM refused r
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.rejection->'issues', '[]'::jsonb)) issue(value);

CREATE VIEW run_insights.v_submission_refusal_stats AS
SELECT customer_id, check_id, code, activity_type,
       count(*)::integer AS refusals, count(DISTINCT change_request_id)::integer AS change_requests
FROM run_insights.v_submission_refusals
GROUP BY customer_id, check_id, code, activity_type;

CREATE VIEW run_insights.v_park_stats AS
WITH parks AS (
  SELECT DISTINCT a.customer_id, a.record_id, a.change_request_id,
    event.value->'eventData'->'park'->>'id' AS park_id,
    event.value->'eventData'->'park'->>'kind' AS kind,
    event.value->'eventData'->'park'->'cause'->>'code' AS cause
  FROM run_insights.v_record_audits a
  JOIN run_insights.record_parts rp ON rp.record_id = a.record_id AND rp.role = 'events'
  JOIN run_insights.parts p ON p.digest = rp.digest AND p.encoding = 'json'
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.body_json->'events', '[]'::jsonb)) event(value)
  WHERE event.value->'eventData'->'park'->>'id' IS NOT NULL
)
SELECT customer_id, kind, cause, count(*)::integer AS parks,
       count(DISTINCT change_request_id)::integer AS change_requests
FROM parks GROUP BY customer_id, kind, cause;

-- Cost per step already lives in the audit's numbers; aggregate those unchanged facts.
CREATE VIEW run_insights.v_step_cost_stats AS
SELECT a.customer_id, n.key AS activity_type,
       COALESCE(sum(n.value) FILTER (WHERE n.metric = 'cost_usd'), 0)::double precision AS cost_usd,
       COALESCE(sum(n.value) FILTER (WHERE n.metric = 'cost_usd_charged'), 0)::double precision AS charged_usd,
       COALESCE(sum(n.value) FILTER (WHERE n.metric = 'cost_usd_estimated'), 0)::double precision AS estimated_usd,
       count(DISTINCT a.change_request_id)::integer AS change_requests
FROM run_insights.v_record_audits a
JOIN run_insights.numbers n ON n.audit_id = a.id AND n.scope = 'step'
GROUP BY a.customer_id, n.key;

GRANT SELECT ON run_insights.v_submission_refusals, run_insights.v_submission_refusal_stats,
  run_insights.v_park_stats, run_insights.v_step_cost_stats TO grafana_rogo_ro;
