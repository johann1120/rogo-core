-- One CR store, Phase 8.4 (_plans/one-cr-store.md): the workflow's progress names no attempt. A
-- step's, a gate's and the park's record ids are read from where the store placed each attempt (the
-- 5.1 link columns `step_key`/`run`/`round`/`seat` against `doc.runs`), never held in the progress:
-- every stored `doc.progress.state` loses `steps.*.recordIds`, `steps.*.recordBundleRef`,
-- `gates.*.recordIds`, `gates.*.accumulatedRecordIds`, `gates.*.reviseRecordIds`,
-- `gates.*.recordBundleRef` and `park.recordIds` (`crProgressStateSchema` refuses them). Nothing
-- else in the document moves.

UPDATE change_requests.cr d
   SET doc = jsonb_set(d.doc, '{progress,state}', p.state)
  FROM (
    SELECT c.cr_id,
           (c.doc -> 'progress' -> 'state')
             || jsonb_build_object(
                  'steps',
                  COALESCE(
                    (SELECT jsonb_object_agg(s.key, s.value - 'recordIds' - 'recordBundleRef')
                       FROM jsonb_each(c.doc -> 'progress' -> 'state' -> 'steps') AS s),
                    '{}'::jsonb))
             || jsonb_build_object(
                  'gates',
                  COALESCE(
                    (SELECT jsonb_object_agg(
                              g.key,
                              g.value - 'recordIds' - 'accumulatedRecordIds' - 'reviseRecordIds'
                                - 'recordBundleRef')
                       FROM jsonb_each(c.doc -> 'progress' -> 'state' -> 'gates') AS g),
                    '{}'::jsonb))
             || jsonb_build_object(
                  'park',
                  CASE
                    WHEN jsonb_typeof(c.doc -> 'progress' -> 'state' -> 'park') = 'object'
                      THEN (c.doc -> 'progress' -> 'state' -> 'park') - 'recordIds'
                    ELSE 'null'::jsonb
                  END) AS state
      FROM change_requests.cr c
     WHERE c.doc ? 'progress'
       AND jsonb_typeof(c.doc -> 'progress' -> 'state') = 'object'
  ) p
 WHERE p.cr_id = d.cr_id;
