-- Prepares a second instance's restored, rewritten database (`rogo_merge_src`) to be added to
-- local's beside the first (scripts/prod-copy/to-local.sh `add`). Run in the SOURCE database.
-- psql variables, read from the target just before: target_max — a JSON object
--   {"revision_sequence": n, "changes_seq": n, "outbox_seq": n}; target_customers — a JSON array of
--   its customers' names; suffix — what a colliding customer's name gets (`demo`).
-- What collides between two Rogo databases, and how:
--   * The seeded rows (agents, activities, providers, model entries, the `shyfox` client, systems,
--     global settings) share their ids: the target's are kept (the insert skips them).
--   * A customer of the same name: the source's keeps its own id and is renamed `<name>-<suffix>`,
--     so its work items keep their numbers (unique per customer) and its counter.
--   * Global counters: produced document revisions' `sequence`, run_insights.changes' and the
--     agent signal outbox's `seq` move past the target's highest.
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;
create temporary table merge_max as select (:'target_max')::jsonb j;

update organization.customers c set name = c.name || '-' || :'suffix'
 where c.name in (select jsonb_array_elements_text(:'target_customers'::jsonb));

update change_requests.produced_document_revisions
   set sequence = sequence + (select (j->>'revision_sequence')::bigint from merge_max);
update run_insights.changes set seq = seq + (select (j->>'changes_seq')::bigint from merge_max);
update platform.agent_signal_outbox set seq = seq + (select (j->>'outbox_seq')::bigint from merge_max);
commit;
