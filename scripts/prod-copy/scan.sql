-- What rewrite.sql must leave behind (_plans/prod-copy-to-local.md 2.4's verification): prints one
-- line per text, varchar or jsonb column still holding a path under the source's SOURCE_ROOT that is
-- not the copy's own, then one line per provider with a URL. No output = clean.
-- psql variables: src_root (the source's SOURCE_ROOT), copy_dir (the copy's `_copy/`).
\set ON_ERROR_STOP on
create temporary table copy_scan (what text);
insert into copy_scan values (:'src_root'), (:'copy_dir');
do $$
declare
  c record; n bigint;
  src text := (select what from copy_scan limit 1);
  cp text := (select what from copy_scan offset 1 limit 1);
begin
  for c in
    select table_schema s, table_name t, column_name col
      from information_schema.columns
     where table_schema not in ('pg_catalog', 'information_schema', 'pg_toast')
       and table_schema not like 'pg_temp%'
       and table_name <> '_prisma_migrations'
       and data_type in ('text', 'character varying', 'jsonb')
       and (table_schema, table_name) in (
         select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE')
  loop
    -- Every occurrence of the source root, minus the ones that are the copy's own paths.
    execute format(
      'select count(*) from %I.%I where (length(%I::text) - length(replace(%I::text, $1, ''''))) / length($1)'
      ' > (length(%I::text) - length(replace(%I::text, $2, ''''))) / length($2)',
      c.s, c.t, c.col, c.col, c.col, c.col) using src || '/', cp || '/' into n;
    if n > 0 then raise notice 'copy-scan: %.%.% holds % source paths', c.s, c.t, c.col, n; end if;
  end loop;
end $$;
select 'copy-scan: provider ' || id || ' has a URL' from models.providers where base_url is not null;
