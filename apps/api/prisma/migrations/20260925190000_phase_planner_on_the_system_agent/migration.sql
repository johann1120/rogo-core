-- pipeline-efficiency #3 — `phase_planner` is a system activity. The system
-- agent renders `phase-plan.md` from plan.yaml's slice for the phase; no model
-- runs.
--
-- The seed only FILLS a missing global assignment and never changes one that
-- exists (`prisma/seed.ts`: it never touches rows it does not own). So a stack
-- seeded before this change keeps the row the old policy wrote: the headless
-- dsh agent on a rig (local, develop, prod), the Null agent on a hermetic
-- stack (e2e). A model agent is now refused before it starts
-- (`core/assignments/runs-on.ts`), which is loud but parks the first phase of
-- every change request; the Null agent would deliver no phase plan at all.
--
-- So every phase_planner row that names an agent moves to the system agent —
-- the fixed catalog id `CATALOG_AGENT_IDS.system` — at every scope and every
-- assurance level, because no other agent can work the step any more. A row
-- whose agent_id is NULL is an explicit skip somebody chose, and is left as it
-- is. A fresh database has no rows to move (migrations run before the seed
-- creates the system agent); the EXISTS keeps the foreign key satisfied on any
-- database where that agent is missing.
--
-- Data only: no schema change.
UPDATE "activity_agents"
SET "agent_id" = '00000000-0000-4000-8000-000000000012',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "activity_type" = 'phase_planner'
  AND "agent_id" IS NOT NULL
  AND "agent_id" <> '00000000-0000-4000-8000-000000000012'
  AND EXISTS (
    SELECT 1 FROM "agents" WHERE "id" = '00000000-0000-4000-8000-000000000012'
  );
