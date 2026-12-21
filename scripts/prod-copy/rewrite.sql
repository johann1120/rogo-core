-- Run once on a copy right after the restore, before api starts (_plans/prod-copy-to-local.md 2.4).
-- psql variables (scripts/prod-copy/copy.sh): src_root / src_data — the source box's SOURCE_ROOT
-- and DATA_DIR; copy_root / copy_data — the copy's. One transaction: all of it or none.
-- `keep_runs` (set by `copy:local`, scripts/prod-copy/to-local.sh): the copy carries the source's
-- work on — its Temporal comes along (_plans/copy-local-runs-carry-on.md) — so assignments,
-- provider routes, settings, open attempts and open runs stay as the source had them. Unset (the
-- throwaway `copy:from` stack), the copy is inert.
\set ON_ERROR_STOP on
begin;
-- The run record's tables refuse UPDATE by trigger (run_insights.refuse_change): they are the
-- source's audit, immutable on the source. The copy is not the audit, so its rewrite runs with
-- triggers off for this transaction only (`rogo` is the container's superuser).
set local session_replication_role = replica;

-- ── Paths ──────────────────────────────────────────────────────────────────
-- Every text, varchar and jsonb column, not a list: absolute paths sit in worktree_path,
-- hosted_sessions.cwd, activity_records.session_path and cr_transcripts.source_path (the path a
-- harness reported for a file the CR store copied, one-cr-store 7.3; the copied bytes on
-- shared.blobs are the source's record and are kept as they are), and also in JSON (transcript files,
-- start options, activity input/output) and in free text (events, turns). DATA_DIR first, through
-- placeholders: on mac02 the copy's own paths start with the source's SOURCE_ROOT, so a second
-- plain replace would rewrite the first one's result.
create temporary table copy_paths (src text, dst text, ord int);
insert into copy_paths values
  (:'src_data' || '/', '@@ROGO_COPY_DATA@@/', 1),
  (:'src_root' || '/', '@@ROGO_COPY_ROOT@@/', 2),
  ('@@ROGO_COPY_DATA@@/', :'copy_data' || '/', 3),
  ('@@ROGO_COPY_ROOT@@/', :'copy_root' || '/', 4);

do $$
declare
  c record; p record; n bigint; total bigint := 0;
begin
  for c in
    select table_schema s, table_name t, column_name col, data_type dt,
           character_maximum_length len
      from information_schema.columns
     where table_schema not in ('pg_catalog', 'information_schema', 'pg_toast')
       and table_schema not like 'pg_temp%'
       and table_name <> '_prisma_migrations'
       and data_type in ('text', 'character varying', 'jsonb')
       -- A generated column takes no update; it follows the columns it is computed from.
       and is_generated = 'NEVER'
       and (table_schema, table_name) in (
         select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE')
  loop
    for p in select * from copy_paths order by ord loop
      if c.dt = 'jsonb' then
        execute format('update %I.%I set %I = replace(%I::text, $1, $2)::jsonb where strpos(%I::text, $1) > 0',
                       c.s, c.t, c.col, c.col, c.col) using p.src, p.dst;
      elsif c.len is not null then
        -- A bounded varchar keeps its bound: a longer copy path is cut at it (free text such as
        -- model_decisions.state_summary; a throwaway copy's wording, never a path it runs on).
        execute format('update %I.%I set %I = left(replace(%I, $1, $2), %s) where strpos(%I, $1) > 0',
                       c.s, c.t, c.col, c.col, c.len, c.col) using p.src, p.dst;
      else
        execute format('update %I.%I set %I = replace(%I, $1, $2) where strpos(%I, $1) > 0',
                       c.s, c.t, c.col, c.col, c.col) using p.src, p.dst;
      end if;
      get diagnostics n = row_count;
      if p.ord = 2 or p.ord = 1 then total := total + n; end if;
    end loop;
  end loop;
  raise notice 'copy: % path values rewritten', total;
end $$;

\if :{?keep_runs}
\else
-- ── Providers ──────────────────────────────────────────────────────────────
-- The runtime reads the route from this column (PrismaProviderRegistry). NULL = no route on this
-- box; the seed fills it again only from a `--route` (copyEnvProviderUrls).
update models.providers set base_url = null;

-- ── Assignments ────────────────────────────────────────────────────────────
-- Every scope (global, customer, repository, change request) onto the Null agent, panels gone
-- (their (activity_agent_id, agent_id) unique would not hold on one agent). The System agent's
-- own steps (phase_planner, local_verification, …) stay on System, as on the hermetic default.
delete from agent_execution.activity_agent_panel_members;
update agent_execution.activity_agents
   set agent_id = '00000000-0000-4000-8000-000000000010'
 where agent_id is not null
   and agent_id <> '00000000-0000-4000-8000-000000000012';

-- ── Settings that would beat the copy's env ────────────────────────────────
-- A database override wins over env (settings resolve order), so prod's own would undo the
-- overlay's switches. Dispatch never acts on the copy (`dispatcher.acts`, customer scope).
delete from platform.setting_overrides
 where key in (
   'dispatcher.acts', 'dispatching-the-work.acts',
   'dispatcher.sweepMs', 'dispatching-the-work.sweepMs',
   'dispatcher.fetchMs', 'dispatching-the-work.fetchMs',
   'dispatcher.judgeMaxPerDay', 'dispatching-the-work.judgeMaxPerDay',
   'bot-hooks.botHookDispatchMs', 'serving-bots.botHookDispatchMs',
   'workflow.leftoverReaperIntervalMs',
   'review-and-ship.baseConflictProposeMs', 'merge-conflicts.proposeMs',
   'code-map.functionalAreaRefreshIntervalMs', 'the-code-map.functionalAreaRefreshIntervalMs');

\endif

-- ── Outbound ───────────────────────────────────────────────────────────────
-- Bot hooks name listeners on mac02 itself (the dev bots); nothing is delivered from the copy.
update run_insights.subscriptions set active = false;
update run_insights.deliveries set given_up_at = now() where delivered_at is null and given_up_at is null;
update run_insights.sealed_outbox set delivered_at = now() where delivered_at is null;
update platform.agent_signal_outbox set published_at = now() where published_at is null;
-- The CR store's outbox (_plans/one-cr-store.md): its exports are the source's, never the copy's.
-- Its document (`cr.doc`, jsonb) and the attempts' link columns (`activity_records.step_key`,
-- `run`, `round`, `seat`) hold no path of a box; the loops above rewrite whatever text they do.
-- The CR's own records moved into the document (one-cr-store 6.3, 6.4: `redos`, `stepIns`,
-- `comments`, `reviewThreads`, `baseConflicts`, `decisionActions`, `areaListRevisions`) are
-- kept as the source had them, as their tables were: a merge-conflict proposal the source's api held
-- runs out on its lease and is claimed again; the jsonb loop rewrites any path a comment carries.
update change_requests.cr_outbox set exported_at = now() where exported_at is null;
-- Ticket boards (_docs/features/ticket-triage.md): a connection names a customer's live Monday
-- boards, so no copy triages them — `copy:local` included. Every connection is switched off and the
-- global switch's override removed; the copy's env has no CONNECTOR_SECRET_KEY, so no stored token
-- opens either. A dump from before the table existed has none to switch off.
do $$
begin
  if to_regclass('product.ticket_board_connections') is not null then
    execute 'update product.ticket_board_connections set enabled = false';
  end if;
end $$;
delete from platform.setting_overrides where key = 'product-tickets.enabled';

-- ── Run state ──────────────────────────────────────────────────────────────
-- The source's processes are not here: their attempts are not running, their leases are not held,
-- their runs are closed. There is no "interrupted" value; the nearest of each set is used:
-- an attempt `cancelled`, a run ended `stranded_reset` (its `endReason` in the CR store document's
-- `runs`, `cr.doc`, one-cr-store 6.1; the order of the runs kept).
-- Kept by `copy:local`: its Temporal carries the runs on, and a running attempt is retried there.
\if :{?keep_runs}
\else
update change_requests.activity_records
   set status = 'cancelled'
 where status = 'in_progress';
update change_requests.cr
   set doc = jsonb_set(doc, '{runs}', (
     select jsonb_agg(
              case when t.run->>'endedAt' is null
                   then t.run || jsonb_build_object(
                          'endedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                          'endReason', 'stranded_reset')
                   else t.run end
              order by t.ord)
       from jsonb_array_elements(doc->'runs') with ordinality as t(run, ord)))
 where jsonb_typeof(doc->'runs') = 'array'
   and exists (select 1 from jsonb_array_elements(doc->'runs') as r(run) where r.run->>'endedAt' is null);
-- A person's step-in requests and notes for a running step (`doc.interventions`, one-cr-store 7.1):
-- the runs they were left for are not running here. They lived in Redis before, which no copy
-- carried; carried on by `copy:local`, whose runs go on.
update change_requests.cr set doc = doc - 'interventions' where doc ? 'interventions';
\endif
update agent_execution.hosted_sessions set status = 'parked' where status = 'live';
delete from agent_execution.session_leases;
-- Every lease: the preview slots and the verification runs' port blocks (one-cr-store 7.2) alike.
delete from change_requests.cr_leases;
delete from models.subscription_leases;
delete from shared.sweep_leases;

commit;
