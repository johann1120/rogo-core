-- Run after every `up` of a copy (_plans/prod-copy-to-local.md 3.4). The api's entrypoint seeds on
-- every boot, and in development the seed adds the rig repo `rogo-mvp-test` and its org tree
-- (seed.ts; no switch turns that off outside production). The copy governs what its source
-- governs, never the rig, so that tree goes. The `shyfox` client and customer stay: the seeded
-- systems refer to them and the source's own repositories may sit under them.
\set ON_ERROR_STOP on
begin;
delete from platform.setting_overrides
 where scope_level = 'repository'
   and scope_id in (select id from organization.repositories where name = 'rogo-mvp-test'
                     and clone_path = 'shyfox/rogo-mvp-test/_repos/rogo-mvp-test');
-- Cascades to its project, repository and repository-scope assignments.
delete from organization.products p
 using organization.customers c
 where p.customer_id = c.id
   and c.client_id = '00000000-0000-4000-8000-000000000101'
   and c.name = 'shyfox'
   and p.name = 'rogo-mvp-test';
commit;
