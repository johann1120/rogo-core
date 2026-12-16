-- One CR store, Phase 8.6 (_plans/one-cr-store.md): the workflow's progress folds into the CR
-- document. Every `cr_state` row's state goes into its change request's `cr.doc` as `progress`
-- (`{ state, updatedAt }`, `crViewProgressSchema`), then `cr_state` is dropped. The store writes
-- the progress from here on (`progressWritten`, `progressAdvanced`), with the index columns and the
-- change request's own columns (status, pr_url, started_at, completed_at, paused_at) in the same
-- transaction.

-- A change request with a state and no CR store row (none is expected: 3.3 made one for each)
-- gets its row, at its state's generation.
INSERT INTO change_requests.cr (cr_id, doc, generation, version, status, waiting_on, customer_id)
SELECT s.cr_id, '{}'::jsonb, s.generation, 0, c.status, s.state -> 'park' ->> 'kind', pd.customer_id
  FROM change_requests.cr_state s
  JOIN change_requests.change_requests c ON c.id = s.cr_id
  LEFT JOIN organization.repositories r ON r.id = c.repository_id
  LEFT JOIN organization.projects pj ON pj.id = r.project_id
  LEFT JOIN organization.products pd ON pd.id = pj.product_id
ON CONFLICT (cr_id) DO NOTHING;

UPDATE change_requests.cr d
   SET doc = d.doc || jsonb_build_object(
         'progress',
         jsonb_build_object(
           'state', s.state,
           'updatedAt', to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
  FROM change_requests.cr_state s
 WHERE s.cr_id = d.cr_id;

DROP TABLE change_requests.cr_state;
